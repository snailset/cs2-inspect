const $ = id => document.getElementById(id);
const itemKey = item => item.def + ':' + item.paint;
const teamName = team => (team === 2 ? 'T' : 'CT');
const categoryKey = item => (item.kind === 'agent' ? item.team : item.def);
const categoryLabels = { weapon: '枪械', knife: '刀具类型', glove: '手套类型', agent: '阵营' };

function thumbnail(item) {
  const thumb = document.createElement('span');
  thumb.className = 'thumbnail';
  const fallback = document.createElement('span');
  fallback.className = 'thumbfallback';
  fallback.textContent = item?.preview ? '预览' : '款式不可用';
  thumb.append(fallback);
  if (!item?.preview) return thumb;
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.width = 88;
  image.height = 64;
  thumb.classList.add('loading');
  image.onload = () => {
    thumb.classList.remove('loading');
    fallback.hidden = true;
  };
  image.onerror = () => {
    thumb.classList.remove('loading');
    image.hidden = true;
    fallback.textContent = '暂无图片';
  };
  image.src = item.preview;
  thumb.append(image);
  return thumb;
}

function subtitle(item, preset) {
  if (!item) return '饰品库中找不到此款式';
  if (item.kind === 'agent') return teamName(item.team) + ' · #' + item.def;
  if (preset) return '模板 ' + preset.seed + ' · ' + item.group;
  return item.group + ' · #' + item.paint;
}

function itemButton(item, preset, select) {
  const button = document.createElement('button');
  button.className = 'item';
  button.type = 'button';
  button.disabled = !item;
  button.dataset.item = itemKey(preset ?? item);
  button.dataset.preset = preset?.id ?? '';
  const text = document.createElement('span');
  text.className = 'itemtext';
  const name = document.createElement('span');
  name.className = 'itemname';
  name.textContent = preset?.title || item?.skinName || '款式不可用';
  const meta = document.createElement('span');
  meta.className = 'sub';
  meta.textContent = subtitle(item, preset);
  text.append(name, meta);
  button.append(thumbnail(item), text);
  button.onclick = () => select(item, preset);
  return button;
}

export function createLibrary({ catalog, editor, saved, enterGroups, removeItem, notice }) {
  const items = new Map(catalog.map(item => [itemKey(item), item]));
  const drafts = new Map();
  let kind, selected, selectedId, group;
  let categoryItems = [];

  function markSelection() {
    for (const button of $('items').querySelectorAll('.item')) {
      const chosen =
        kind === 'presets'
          ? button.dataset.preset === selectedId
          : !!selected && button.dataset.item === itemKey(selected);
      button.classList.toggle('chosen', chosen);
      button.setAttribute('aria-pressed', String(chosen));
    }
  }

  function select(item, preset) {
    selected = item;
    selectedId = preset?.id;
    editor.select(item, preset, item && saved(item));
    notice('');
    markSelection();
  }

  function showItems() {
    const presets = kind === 'presets';
    const query = $('search').value.trim().toLowerCase();
    const list = presets
      ? [...group.items].reverse()
      : categoryItems.filter(item => {
          const id = kind === 'agent' ? item.def : item.paint;
          return (item.name + ' ' + id).toLowerCase().includes(query);
        });
    $('count').textContent = list.length + ' 款';
    const fragment = document.createDocumentFragment();
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = presets ? '暂无饰品' : kind === 'agent' ? '没有匹配的探员' : '没有匹配的皮肤';
      fragment.append(empty);
    }
    for (const entry of list) {
      if (!presets) {
        fragment.append(itemButton(entry, null, select));
        continue;
      }
      const row = document.createElement('div');
      row.className = 'presetrow';
      const button = itemButton(items.get(itemKey(entry)), entry, select);
      const remove = $('deletegroup').cloneNode(true);
      remove.removeAttribute('id');
      remove.hidden = false;
      remove.disabled = false;
      remove.title = '移出组合';
      remove.setAttribute('aria-label', '移出饰品：' + (entry.title || button.textContent));
      remove.onclick = () => removeItem(entry.id);
      row.append(button, remove);
      fragment.append(row);
    }
    $('items').replaceChildren(fragment);
    markSelection();
  }

  function chooseCategory(preferred, draft) {
    const key = Number($('category').value);
    categoryItems = catalog.filter(item => item.kind === kind && categoryKey(item) === key);
    $('groupname').textContent = kind === 'agent' ? teamName(key) : (categoryItems[0]?.group ?? '');
    $('search').value = draft?.query ?? '';
    showItems();
    select(categoryItems.includes(preferred) ? preferred : categoryItems[0]);
    if (draft && selected) editor.restore(draft.editor);
    $('items').scrollTop = draft?.scroll ?? 0;
  }

  function showCategories(preferred, draft) {
    const agent = kind === 'agent';
    $('categorylabel').textContent = '1 · 选择' + categoryLabels[kind];
    $('itemlabel').textContent = agent ? '2 · 选择探员' : '2 · 选择皮肤';
    $('search').placeholder = agent ? '搜索探员名称或编号' : '搜索名称或皮肤编号';
    $('search').setAttribute('aria-label', $('search').placeholder);
    const categories = new Map();
    for (const item of catalog) {
      if (item.kind !== kind) continue;
      const key = categoryKey(item);
      if (!categories.has(key))
        categories.set(key, { label: agent ? teamName(key) : item.group, count: 0 });
      categories.get(key).count++;
    }
    const options = [...categories.entries()];
    if (agent) options.sort(([a], [b]) => a - b);
    $('category').replaceChildren(
      ...options.map(([id, category]) => new Option(category.label + ' · ' + category.count + ' 款', id)),
    );
    if (preferred) $('category').value = categoryKey(preferred);
    chooseCategory(preferred, draft);
  }

  function showGroup(next, preferredId, entering = false) {
    const sameGroup = next.id === group?.id;
    group = next;
    if (kind !== 'presets') return;
    const draft = drafts.get('presets');
    const scroll = sameGroup && !entering ? $('items').scrollTop : 0;
    const preferred =
      preferredId ?? (sameGroup ? selectedId : null) ?? (draft?.group === next.id ? draft.id : null);
    const preset =
      group.items.find(item => item.id === preferred) ??
      group.items.findLast(item => items.has(itemKey(item)));
    showItems();
    // Reloading the list after a deletion must keep edits to a different, surviving item.
    if (!selected || !sameGroup || selectedId !== preset?.id) {
      const item = preset && items.get(itemKey(preset));
      select(item, preset);
      if (item && draft?.id === preset.id) editor.restore(draft.editor);
    }
    $('items').scrollTop = entering && draft && draft.id === preset?.id ? draft.scroll : scroll;
  }

  function switchTab(next, preferred) {
    if (!next || next === kind) return;
    if (selected) {
      drafts.set(kind, {
        item: selected,
        id: selectedId,
        group: group?.id,
        query: $('search').value,
        scroll: $('items').scrollTop,
        editor: editor.snapshot(),
      });
    } else if (kind) {
      drafts.delete(kind);
    }
    kind = next;
    selected = null;
    selectedId = null;
    notice('');
    $('stickersection').open = false;
    for (const button of $('tabs').children) {
      const active = button.dataset.kind === kind;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    const presets = kind === 'presets';
    $('groupcontrols').hidden = !presets;
    $('selectors').hidden = presets;
    $('items').setAttribute(
      'aria-label',
      presets ? '组合饰品' : kind === 'agent' ? '二级：具体探员' : '二级：具体皮肤',
    );
    if (presets) {
      showGroup(group, null, true);
      enterGroups();
    } else {
      const draft = drafts.get(kind);
      showCategories(preferred ?? draft?.item, draft);
    }
  }

  $('tabs').onclick = event => switchTab(event.target.dataset.kind);
  $('category').onchange = () => chooseCategory();
  $('search').oninput = showItems;
  const first = items.get('7:44') ?? catalog[0];
  switchTab(first.kind, first);
  return {
    showGroup,
    get inGroups() {
      return kind === 'presets';
    },
  };
}
