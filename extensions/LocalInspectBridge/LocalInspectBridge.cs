using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using CounterStrikeSharp.API;
using CounterStrikeSharp.API.Core;
using CounterStrikeSharp.API.Core.Attributes;
using CounterStrikeSharp.API.Modules.Commands;
using CounterStrikeSharp.API.Modules.Timers;

[MinimumApiVersion(381)]
public sealed class LocalInspectBridge : BasePlugin
{
    public override string ModuleName => "LocalInspectBridge";
    public override string ModuleVersion => "1.1.1";
    public override string ModuleAuthor => "Local CS2 Inspect";
    public override string ModuleDescription => "Apply one local item after loading its data; preserve other equipment.";
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
    private readonly Dictionary<string, Job> jobs = new();
    // Only the owner in profile.json can submit jobs. Game state is owned by the server thread.
    private Job? pending;
    private volatile bool loaded;
    private ulong allowedSteam;
    private static readonly HashSet<int> Pistols = new() { 1, 2, 3, 4, 30, 32, 36, 61, 63, 64 };
    private static readonly HashSet<int> Primaries = new() { 7, 8, 9, 10, 11, 13, 14, 16, 17, 19, 23, 24, 25, 26, 27, 28, 29, 33, 34, 35, 38, 39, 40, 60 };
    private static readonly HashSet<int> Gloves = new() { 4725, 5027, 5030, 5031, 5032, 5033, 5034, 5035 };

    private sealed class Job
    {
        public string id { get; set; } = "";
        public string status { get; set; } = "pending";
        public string error { get; set; } = "";
        public string focus { get; set; } = "";
        public string kind { get; set; } = "";
        public int requestedDef { get; set; }
        public int previousDef { get; set; }
        public int activeDef { get; set; }
        public int appliedDef { get; set; }
        public int paint { get; set; }
        public int seed { get; set; }
        public nint Pawn;
        public string PreviousSlot = "";
        public string PreviousName = "";
        public string TargetSlot = "";
        public string TargetName = "";
        public DateTime Created = DateTime.UtcNow;
        public volatile string? ScheduleError;
    }

    public override void Load(bool hotReload)
    {
        var path = Path.GetFullPath(Path.Combine(ModuleDirectory, "../../../../../../../data/profile.json"));
        using var profile = JsonDocument.Parse(File.ReadAllText(path).TrimStart('\uFEFF'));
        allowedSteam = ulong.Parse(profile.RootElement.GetProperty("steamId").GetString()!);
        loaded = true;
        RegisterListener<Listeners.OnMapEnd>(OnMapEnd);
        AddCommand("inspect_apply", "Local console: apply one selected item", ApplyCommand);
        AddCommand("inspect_result", "Local console: query apply result", (caller, command) => {
            if (caller != null) return;
            command.ReplyToCommand(jobs.TryGetValue(command.GetArg(1), out var job) ? JsonSerializer.Serialize(job) : "{\"status\":\"missing\"}");
        });
        AddCommand("inspect_inventory", "Local console: inspect current equipment", InventoryCommand);
        AddCommand("inspect_plan", "Local console: preview an item replacement without changing equipment", (caller, command) => {
            if (caller != null) return;
            try {
                var wp = Integration();var player = Find(allowedSteam);
                if (!Alive(player)) throw new InvalidOperationException("Player must be alive");
                _ = PlayerInfo(wp, player!);
                var kind = command.GetArg(1);var def = int.Parse(command.GetArg(2));
                var slot = kind == "glove" ? "" : Slot(def);
                var all = player!.PlayerPawn.Value!.WeaponServices!.MyWeapons.Select(h => h.Value).Where(w => w is { IsValid: true }).Select(w => Definition(w)).ToArray();
                command.ReplyToCommand(JsonSerializer.Serialize(new { requestedDef = def, target = kind == "glove" ? "gloves" : IsKnife(def) ? "weapon_knife" : wp.Map[def],
                    replace = all.Where(d => slot != "" && Slot(d) == slot).ToArray(), keep = all.Where(d => slot == "" || Slot(d) != slot).ToArray(), focus = kind == "glove" ? "preserve" : slot }));
            } catch (Exception e) { command.ReplyToCommand("INSPECT_ERROR " + RootMessage(e)); }
        });
        AddCommand("inspect_ready", "Local console: verify plugin integration", (caller, command) => {
            if (caller != null) return;
            try { var wp = Integration(); command.ReplyToCommand("INSPECT_READY " + wp.Map.Count); }
            catch (Exception e) { command.ReplyToCommand("INSPECT_ERROR " + RootMessage(e)); }
        });
    }

    public override void Unload(bool hotReload)
    {
        loaded = false;
        pending = null;
        jobs.Clear();
    }

    private void OnMapEnd()
    {
        // Map changes cancel both the work timers and their watchdog.
        if (pending != null) EndJob(pending, "Map changed; apply again after spawning");
    }

    private static int Definition(CBasePlayerWeapon? weapon) => weapon is { IsValid: true } ? weapon.AttributeManager.Item.ItemDefinitionIndex : 0;
    private static bool IsKnife(int def) => def == 42 || def == 59 || (def >= 500 && def <= 526);
    private static string Slot(int def) => def switch {
        _ when IsKnife(def) => "slot3",
        _ when Pistols.Contains(def) => "slot2",
        _ when Primaries.Contains(def) => "slot1",
        49 => "slot5",
        44 => "slot6",
        43 => "slot7",
        45 => "slot8",
        47 => "slot9",
        46 or 48 => "slot10",
        31 => "slot11",
        _ => ""
    };
    private static string RootMessage(Exception e) => (e is TargetInvocationException { InnerException: not null } invocation ? invocation.InnerException : e)!.Message;
    private static CCSPlayerController? Find(ulong steam) => Utilities.GetPlayers().FirstOrDefault(p => p.IsValid && !p.IsBot && p.SteamID == steam);
    private static bool Alive(CCSPlayerController? player) => player is { IsValid: true, PawnIsAlive: true } && player.PlayerPawn.Value is { IsValid: true, WeaponServices: not null };

    private sealed class WP
    {
        public object Instance = null!;
        public object Sync = null!;
        public Type Type = null!;
        public MethodInfo ReadData = null!;
        public Type Info = null!;
        public IDictionary<int, string> Map = null!;
    }

    private static WP Integration()
    {
        var type = AppDomain.CurrentDomain.GetAssemblies().Select(a => a.GetType("WeaponPaints.WeaponPaints", false)).LastOrDefault(t => t != null)
            ?? throw new InvalidOperationException("WeaponPaints is not loaded");
        var wp = new WP { Type = type };
        wp.Instance = type.GetProperty("Instance", All)?.GetValue(null)
            ?? throw new InvalidOperationException("WeaponPaints instance is not ready");
        wp.Sync = type.GetField("WeaponSync", All)?.GetValue(null)
            ?? throw new InvalidOperationException("WeaponPaints database cache is not ready");
        wp.ReadData = wp.Sync.GetType().GetMethod("GetPlayerData", All)
            ?? throw new InvalidOperationException("WeaponPaints.GetPlayerData is missing");
        var parameters = wp.ReadData.GetParameters();
        if (parameters.Length != 1 || !typeof(Task).IsAssignableFrom(wp.ReadData.ReturnType))
            throw new InvalidOperationException("WeaponPaints.GetPlayerData is incompatible");
        wp.Info = parameters[0].ParameterType;
        wp.Map = type.GetProperty("WeaponDefindex", All)?.GetValue(null) as IDictionary<int, string>
            ?? throw new InvalidOperationException("WeaponPaints item definitions are missing");
        return wp;
    }

    private static object PlayerInfo(WP wp, CCSPlayerController player)
    {
        var info = Activator.CreateInstance(wp.Info)!;
        var values = new Dictionary<string, object?> {
            ["UserId"] = player.UserId, ["Slot"] = player.Slot, ["Index"] = (int)player.Index,
            ["SteamId"] = player.SteamID.ToString(), ["Name"] = player.PlayerName,
            ["IpAddress"] = player.IpAddress?.Split(':')[0]
        };
        foreach (var pair in values) wp.Info.GetProperty(pair.Key, All)!.SetValue(info, pair.Value);
        return info;
    }

    private void ApplyCommand(CCSPlayerController? caller, CommandInfo command)
    {
        if (caller != null) return;
        var id = command.GetArg(1);
        if (!Regex.IsMatch(id, "^[a-f0-9]{24}$") || !ulong.TryParse(command.GetArg(2), out var steam) || steam != allowedSteam || !int.TryParse(command.GetArg(4), out var def)) {
            command.ReplyToCommand("INSPECT_ERROR invalid request"); return;
        }
        if (jobs.ContainsKey(id)) { command.ReplyToCommand("INSPECT_ACCEPTED " + id); return; }
        if (pending != null) { command.ReplyToCommand("INSPECT_ERROR player request is busy"); return; }
        var kind = command.GetArg(3);
        var player = Find(steam);
        if (!Alive(player)) { command.ReplyToCommand("INSPECT_ERROR choose a team and spawn first"); return; }
        Job? job = null;
        try {
            var wp = Integration();
            var active = player!.PlayerPawn.Value!.WeaponServices!.ActiveWeapon.Value;
            var previousDef = Definition(active);
            if (kind == "current") { def = previousDef; kind = IsKnife(def) ? "knife" : "weapon"; }
            var valid = kind switch {
                "agent" => true,
                "glove" => Gloves.Contains(def),
                "knife" => IsKnife(def) && (def is 42 or 59 || wp.Map.ContainsKey(def)),
                "weapon" => !IsKnife(def) && Slot(def) != "" && wp.Map.ContainsKey(def),
                _ => false
            };
            if (!valid) {
                command.ReplyToCommand("INSPECT_ERROR invalid item"); return;
            }
            var info = PlayerInfo(wp, player);
            var cutoff = DateTime.UtcNow.AddMinutes(-5);
            foreach (var old in jobs.Values.Where(j => j.Created < cutoff).ToArray()) jobs.Remove(old.id);
            job = new Job {
                id = id, Pawn = player.PlayerPawn.Value!.Handle, kind = kind, requestedDef = def,
                previousDef = previousDef, PreviousSlot = Slot(previousDef), PreviousName = active?.DesignerName ?? "",
                TargetSlot = kind == "glove" ? Slot(previousDef) : Slot(def),
                TargetName = kind switch { "knife" => "weapon_knife", "weapon" => wp.Map[def], _ => "" }
            };
            jobs[id] = job;
            pending = job;
            AddTimer(12f, () => Fail(job, job.ScheduleError ?? "Timed out while applying item"), TimerFlags.STOP_ON_MAPCHANGE);
            _ = Task.Run(() => ReadAndApply(job, wp, info));
        } catch (Exception e) {
            if (job != null) Fail(job, RootMessage(e));
            command.ReplyToCommand("INSPECT_ERROR " + RootMessage(e));
            return;
        }
        command.ReplyToCommand("INSPECT_ACCEPTED " + id);
    }

    private async Task ReadAndApply(Job job, WP wp, object info)
    {
        string? error = null;
        try {
            await (Task)wp.ReadData.Invoke(wp.Sync, new[] { info })!;
        } catch (Exception e) { error = RootMessage(e); }
        if (!loaded) return;
        try {
            Server.NextFrame(() => {
                if (error != null) Fail(job, error);
                else ApplyLoaded(job, wp);
            });
        } catch (Exception e) {
            // If the frame queue is unavailable, the main-thread watchdog will report the error.
            job.ScheduleError = RootMessage(e);
        }
    }

    private CCSPlayerController? Current(Job job)
    {
        if (!loaded || pending != job) return null;
        var player = Find(allowedSteam);
        if (!Alive(player) || player!.PlayerPawn.Value!.Handle != job.Pawn) { Fail(job, "Player respawned or disconnected; apply again"); return null; }
        return player;
    }

    private void ApplyLoaded(Job job, WP wp)
    {
        var player = Current(job); if (player == null) return;
        try {
            if (job.kind == "agent") {
                wp.Type.GetMethod("GivePlayerAgent", All)!.Invoke(null, new object[] { player });
                job.appliedDef = job.requestedDef;
                job.activeDef = Definition(player.PlayerPawn.Value!.WeaponServices!.ActiveWeapon.Value);
                job.focus = "preserved";
                EndJob(job);
                return;
            }
            if (job.kind == "glove") {
                wp.Type.GetMethod("GivePlayerGloves", All)!.Invoke(wp.Instance, new object[] { player });
                job.appliedDef = job.requestedDef;
                AddTimer(0.35f, () => Focus(job), TimerFlags.STOP_ON_MAPCHANGE);
                return;
            }
            // Replace only the selected equipment slot; keep the player's other weapons untouched.
            var weapons = player.PlayerPawn.Value!.WeaponServices!.MyWeapons.Select(h => h.Value).Where(w => w is { IsValid: true }).ToArray();
            foreach (var weapon in weapons) {
                if (Slot(Definition(weapon)) == job.TargetSlot) weapon!.AddEntityIOEvent("Kill", weapon, null, "", 0.1f);
            }
            AddTimer(0.2f, () => GiveSelected(job), TimerFlags.STOP_ON_MAPCHANGE);
        } catch (Exception e) { Fail(job, RootMessage(e)); }
    }

    private void GiveSelected(Job job)
    {
        var player = Current(job); if (player == null) return;
        try {
            var pointer = player.GiveNamedItem(job.TargetName);
            if (pointer == nint.Zero) throw new InvalidOperationException("Could not create selected weapon");
            var weapon = new CBasePlayerWeapon(pointer);
            job.appliedDef = Definition(weapon);
            if (job.kind == "knife" && (job.requestedDef == 42 || job.requestedDef == 59) && IsKnife(job.appliedDef)) job.requestedDef = job.appliedDef;
            job.paint = weapon.FallbackPaintKit; job.seed = weapon.FallbackSeed;
            AddTimer(0.18f, () => Focus(job), TimerFlags.STOP_ON_MAPCHANGE);
        } catch (Exception e) {
            if (!string.IsNullOrEmpty(job.PreviousName) && job.PreviousSlot == job.TargetSlot) {
                try { player.GiveNamedItem(job.PreviousName); } catch { }
            }
            Fail(job, RootMessage(e));
            if (!string.IsNullOrEmpty(job.PreviousSlot)) player.ExecuteClientCommand(job.PreviousSlot);
        }
    }

    private void Focus(Job job)
    {
        var player = Current(job); if (player == null) return;
        try {
            if (!string.IsNullOrEmpty(job.TargetSlot)) player.ExecuteClientCommand(job.TargetSlot);
            AddTimer(0.2f, () => Finish(job, false), TimerFlags.STOP_ON_MAPCHANGE);
        } catch (Exception e) { Fail(job, RootMessage(e)); }
    }

    private void Finish(Job job, bool fallback)
    {
        var player = Current(job); if (player == null) return;
        try {
            var active = player.PlayerPawn.Value!.WeaponServices!.ActiveWeapon.Value;
            job.activeDef = Definition(active);
            var expected = job.kind == "glove" ? job.previousDef : job.requestedDef;
            if (job.activeDef != expected && !fallback && !string.IsNullOrEmpty(job.PreviousSlot)) {
                player.ExecuteClientCommand(job.PreviousSlot);
                AddTimer(0.2f, () => Finish(job, true), TimerFlags.STOP_ON_MAPCHANGE);return;
            }
            job.focus = job.activeDef == expected ? (job.kind == "glove" ? "preserved" : "selected") : job.activeDef == job.previousDef ? "preserved" : "unconfirmed";
            var actual = job.kind == "glove" ? null : player.PlayerPawn.Value!.WeaponServices!.MyWeapons.Select(h => h.Value).FirstOrDefault(w => w is { IsValid: true } && Definition(w) == job.requestedDef);
            if (actual != null) { job.appliedDef = Definition(actual);job.paint = actual.FallbackPaintKit;job.seed = actual.FallbackSeed; }
            if (job.appliedDef != job.requestedDef) { Fail(job, "Selected weapon model was not confirmed");return; }
            EndJob(job);
            Server.PrintToConsole($"[LocalInspect] applied once: def={job.requestedDef}, active={job.activeDef}, focus={job.focus}");
        } catch (Exception e) { Fail(job, RootMessage(e)); }
    }

    private bool EndJob(Job job, string? error = null)
    {
        // A late completion or timeout must not release a newer request.
        if (pending != job) return false;
        job.status = error == null ? "done" : "error";
        job.error = error ?? "";
        pending = null;
        return true;
    }

    private void Fail(Job job, string message)
    {
        if (EndJob(job, message)) Server.PrintToConsole("[LocalInspect] apply failed: " + message);
    }

    private void InventoryCommand(CCSPlayerController? caller, CommandInfo command)
    {
        if (caller != null) return;
        var player = Find(allowedSteam);
        if (!Alive(player)) { command.ReplyToCommand("{\"alive\":false}");return; }
        var weapons = player!.PlayerPawn.Value!.WeaponServices!;
        command.ReplyToCommand(JsonSerializer.Serialize(new { alive = true, activeDef = Definition(weapons.ActiveWeapon.Value),
            weapons = weapons.MyWeapons.Select(h => h.Value).Where(w => w is { IsValid: true }).Select(w => new { def = Definition(w), name = w!.DesignerName, paint = w.FallbackPaintKit, seed = w.FallbackSeed }).ToArray() }));
    }
}
