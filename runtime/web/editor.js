const $ = id => document.getElementById(id);
const grades = [
  ['崭新', [0, 1, 2, 3, 4, 7]],
  ['略磨', [7, 8, 9, 10, 11, 15]],
  ['久经', [15, 18, 21, 24, 27, 38]],
  ['破损', [38, 39, 40, 41, 42, 45]],
  ['战痕', [45, 50, 63, 76, 90, 100]],
];

// Use integer ticks so rounding never moves a value into the next band.
export function randomWear(grade, band) {
  const edges = grades[grade][1];
  const low = edges[band] * 100;
  const high = edges[band + 1] * 100;
  const count = high - low + (high === 10000 ? 1 : 0);
  return ((low + Math.floor(Math.random() * count)) / 10000).toFixed(4);
}

export function locateWear(wear) {
  if (!Number.isFinite(wear) || wear < 0 || wear > 1) return null;
  const above = edge => wear < edge / 100 || edge === 100;
  const grade = grades.findIndex(([, edges]) => above(edges.at(-1)));
  return { grade, band: grades[grade][1].slice(1).findIndex(above) };
}

function wearButton(label, color, pressed, click) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = 'weargrade-' + color;
  button.setAttribute('aria-pressed', String(pressed));
  button.onclick = click;
  return button;
}

function renderWear({ grade, band }) {
  const buttons = grades.map(([name], index) =>
    wearButton(name, index, grade === index, () => {
      renderWear({ grade: index, band: -1 });
      $('weargrades').children[index].focus();
    }),
  );
  $('weargrades').replaceChildren(...buttons);

  const edges = grades[grade][1];
  const bands = edges.slice(0, -1).map((low, index) => {
    const label = (low / 100).toFixed(2) + '–' + (edges[index + 1] / 100).toFixed(2);
    return wearButton(label, grade, band === index, () => {
      $('wear').value = $('wearslider').value = randomWear(grade, index);
      renderWear({ grade, band: index });
      $('wearbands').children[index].focus();
    });
  });
  $('wearbands').replaceChildren(...bands);
}

function linkSlider(id) {
  const field = $(id);
  const slider = $(id + 'slider');
  const sync = () => {
    if (id === 'wear') renderWear(locateWear(field.valueAsNumber) ?? { grade: 1, band: -1 });
  };
  field.oninput = () => {
    slider.value = field.value;
    sync();
  };
  slider.oninput = () => {
    field.value = slider.value;
    sync();
  };
}

function showPreview(item, retry = false) {
  const image = document.createElement('img');
  image.id = 'previewimage';
  image.hidden = true;
  $('previewimage').replaceWith(image);
  $('monogram').textContent = item?.group ?? '';
  $('monogram').hidden = !item;
  $('previewretry').hidden = true;
  $('previewstatus').textContent = item ? '正在加载图片…' : '';
  $('previewbox').classList.toggle('loading', !!item);
  if (!item) return;

  const finish = loaded => {
    if (image !== $('previewimage')) return;
    image.hidden = !loaded;
    $('monogram').hidden = loaded;
    $('previewretry').hidden = loaded;
    $('previewstatus').textContent = loaded ? '' : '图片暂时无法加载';
    $('previewbox').classList.remove('loading');
  };
  image.alt = item.name;
  image.decoding = 'async';
  image.fetchPriority = 'high';
  image.onload = () => finish(true);
  image.onerror = () => finish(false);
  image.src = item.preview + (retry ? '?retry=1' : '');
}

function createStickerSlot(index) {
  const row = document.createElement('div');
  row.className = 'stickerrow';
  const name = document.createElement('input');
  name.id = 'sticker' + index;
  name.setAttribute('list', 'stickernames');
  name.placeholder = '贴纸 ' + (index + 1) + '：名称或编号';
  name.setAttribute('aria-label', '贴纸 ' + (index + 1));
  const wear = document.createElement('input');
  wear.id = 'scrape' + index;
  wear.type = 'number';
  wear.min = '0';
  wear.max = '1';
  wear.step = 'any';
  wear.value = '0';
  wear.title = '刮痕磨损 0–1';
  wear.setAttribute('aria-label', '贴纸 ' + (index + 1) + ' 磨损');
  row.append(name, wear);
  $('stickerfields').append(row);
  return { name, wear };
}

export function stickerId(input, labels) {
  const text = input.trim();
  if (!text || text === '0') return 0;
  const id = Number(text.split(' · ')[0]);
  if (labels.has(id) && (text === String(id) || text === labels.get(id))) return id;
  throw new Error('请从列表中选择贴纸，或填写有效的贴纸编号。');
}

export function createEditor(stickers) {
  let selected;
  const labels = new Map(stickers.map(s => [s.id, s.id + ' · ' + s.name]));
  const options = document.createDocumentFragment();
  for (const label of labels.values()) options.append(new Option('', label));
  $('stickernames').append(options);
  const slots = Array.from({ length: 5 }, (_, i) => createStickerSlot(i));
  linkSlider('wear');
  linkSlider('seed');
  $('previewretry').onclick = () => showPreview(selected, true);

  function select(item, preset, saved) {
    selected = item;
    showPreview(item);
    $('form').hidden = !item;
    $('selected').textContent = item?.name ?? '选择搭配';
    $('itemmeta').textContent = '';
    if (!item) return;

    const agent = item.kind === 'agent';
    const extras = item.kind === 'weapon' || item.kind === 'knife';
    $('itemmeta').textContent = agent
      ? item.team === 2
        ? '探员 · T'
        : '探员 · CT'
      : item.group + ' · 皮肤编号 ' + item.paint;
    $('finishfields').hidden = $('finishfields').disabled = agent;
    $('weaponextras').hidden = !extras;
    $('stickersection').hidden = item.kind !== 'weapon';
    for (const input of $('weaponextras').querySelectorAll('input')) input.disabled = !extras;
    for (const { name, wear } of slots) name.disabled = wear.disabled = item.kind !== 'weapon';
    if (agent) return;

    const values = preset ?? saved ?? {};
    $('seed').value = $('seedslider').value = values.seed ?? 0;
    $('wear').value = $('wearslider').value = preset?.wear ?? randomWear(1, 4);
    renderWear(locateWear($('wear').valueAsNumber) ?? { grade: 1, band: -1 });
    $('nametag').value = values.nametag ?? '';
    $('stattrak').checked = !!values.stattrak;
    $('stattrakCount').value = values.stattrakCount ?? 0;
    slots.forEach(({ name, wear }, i) => {
      const sticker = values.stickers?.[i];
      name.value = sticker?.id ? (labels.get(sticker.id) ?? String(sticker.id)) : '';
      wear.value = sticker?.wear ?? 0;
    });
  }

  function values() {
    if (!selected) throw new Error('请先选择饰品');
    const { def, paint, kind } = selected;
    if (kind === 'agent') return { def, paint };
    const data = { def, paint, seed: Number($('seed').value), wear: Number($('wear').value) };
    if (kind === 'glove') return data;
    data.nametag = $('nametag').value;
    data.stattrak = $('stattrak').checked;
    data.stattrakCount = Number($('stattrakCount').value);
    if (kind === 'weapon') {
      data.stickers = slots.map(({ name, wear }) => ({
        id: stickerId(name.value, labels),
        wear: Number(wear.value),
      }));
    }
    return data;
  }

  // Save raw field values, including partially edited inputs, only for this page.
  function snapshot() {
    const fields = [...$('form').querySelectorAll('input:enabled')].map(input => ({
      id: input.id,
      value: input.value,
      checked: input.checked,
    }));
    const pressed = id =>
      [...$(id).children].findIndex(button => button.getAttribute('aria-pressed') === 'true');
    return {
      fields,
      details: $('stickersection').open,
      grade: pressed('weargrades'),
      band: pressed('wearbands'),
    };
  }

  function restore(draft) {
    for (const { id, value, checked } of draft.fields) {
      $(id).value = value;
      $(id).checked = checked;
    }
    if (draft.grade >= 0 && selected.kind !== 'agent') renderWear(draft);
    $('stickersection').open = draft.details;
  }

  function preset() {
    const data = values();
    const title =
      selected.kind === 'agent'
        ? selected.name
        : selected.name + ' · 模板 ' + $('seed').value + ' · ' + $('wear').value;
    return { ...data, title };
  }

  return { select, values, preset, snapshot, restore };
}
