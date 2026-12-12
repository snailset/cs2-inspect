const $ = id => document.getElementById(id);

function report(id, message, error = false) {
  $(id).textContent = message;
  $(id).className = error ? 'error' : 'success';
}

export function createOutfits({ api, groups, library, editor, applyGroup, notice }) {
  let current = groups.find(group => group.id === 'default');
  let pendingSave;
  let pendingDelete;
  let updating = false;
  let service = {};

  function sync(next = service) {
    service = next;
    const locked = updating || !service.online;
    $('outfitgroup').disabled = locked;
    $('applygroup').disabled = locked || service.running || !service.database || !current.items.length;
    $('deletegroup').hidden = current.locked;
    $('deletegroup').disabled = locked || current.locked;
    $('newgroup').disabled = locked;
    $('save').disabled = locked;
    for (const id of ['confirmsave', 'confirmnewgroup', 'confirmdeletegroup']) $(id).disabled = locked;
    for (const button of $('items').querySelectorAll('.presetrow > .iconbutton')) button.disabled = locked;
  }

  function show(id, itemId) {
    current = groups.find(group => group.id === id) ?? groups.find(group => group.id === 'default');
    $('outfitgroup').replaceChildren(
      ...groups.map(group => new Option(group.name + '（' + group.items.length + '）', group.id)),
    );
    $('savegroupselect').replaceChildren(...groups.map(group => new Option(group.name, group.id)));
    $('outfitgroup').value = $('savegroupselect').value = current.id;
    library.showGroup(current, itemId);
    sync();
  }

  async function run(action, errorTarget = 'groupnotice') {
    if (updating) return;
    updating = true;
    sync();
    try {
      await action();
    } catch (error) {
      if (errorTarget === 'notice') notice(error.message, 'error');
      else report(errorTarget, error.message, true);
    } finally {
      updating = false;
      sync();
    }
  }

  async function reload() {
    groups = (await api('/api/groups')).groups;
    show(current.id);
  }

  $('outfitgroup').onchange = () => {
    report('groupnotice', '');
    show($('outfitgroup').value);
  };
  $('newgroup').onclick = () => {
    $('newgroupname').value = '';
    $('newgrouperror').textContent = '';
    $('newgroupdialog').showModal();
  };
  $('newgroupform').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const { group } = await api('/api/groups/create', { name: $('newgroupname').value });
      groups.push({ ...group, locked: false });
      show(group.id);
      $('newgroupdialog').close();
      report('groupnotice', '组合已创建');
    }, 'newgrouperror');
  };

  $('save').onclick = () => {
    if (!$('form').reportValidity()) return;
    run(async () => {
      pendingSave = editor.preset();
      await reload();
      $('savingitem').textContent = pendingSave.title;
      $('savegrouperror').textContent = '';
      $('savegroupdialog').showModal();
    }, 'notice');
  };
  $('savegroupform').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const groupId = $('savegroupselect').value;
      const target = groups.find(group => group.id === groupId);
      if (!target) throw new Error('请选择组合');
      const { item } = await api('/api/groups/item/save', { ...pendingSave, groupId });
      target.items.push(item);
      show(groupId, item.id);
      $('savegroupdialog').close();
      if (library.inGroups) report('groupnotice', '已保存');
      else notice('已保存到“' + target.name + '”', 'success');
    }, 'savegrouperror');
  };

  $('deletegroup').onclick = () => {
    if (current.locked) return;
    pendingDelete = current.id;
    $('deletegroupmessage').textContent =
      '将删除“' + current.name + '”及其中 ' + current.items.length + ' 件饰品。';
    $('deletegrouperror').textContent = '';
    $('deletegroupdialog').showModal();
  };
  $('confirmdeletegroup').onclick = () =>
    run(async () => {
      await api('/api/groups/delete', { groupId: pendingDelete, confirmed: true });
      groups = groups.filter(group => group.id !== pendingDelete);
      show('default');
      $('deletegroupdialog').close();
      report('groupnotice', '组合已删除');
    }, 'deletegrouperror');

  function removeItem(itemId) {
    return run(async () => {
      await api('/api/groups/item/delete', { groupId: current.id, itemId });
      current.items = current.items.filter(item => item.id !== itemId);
      show(current.id);
      report('groupnotice', '已移除');
    });
  }

  $('applygroup').onclick = () =>
    run(async () => {
      report('groupnotice', '正在应用“' + current.name + '”…');
      const result = await applyGroup(current.id);
      report('groupnotice', result.refreshed ? '整组已应用' : result.notice, !result.refreshed);
    });
  for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => $(button.dataset.close).close();
  }

  show(current.id);
  return { sync, removeItem, refresh: () => run(reload) };
}
