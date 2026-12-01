'use strict';

const api = window.comic;
const el = Object.fromEntries([...document.querySelectorAll('[id]')].map((node) => [node.id, node]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let state = { unsorted: [], comics: [] };
let currentId = null;
let items = [];
let selected = new Set();
let anchorIndex = -1;
let viewerIndex = -1;
let magnifierEnabled = false;
let draggedIds = [];
let grouped = false;
let comicSort = 'name';
let comicSortDirection = 1;
const scrollPositions = new Map();
const preloadCache = new Map();

/** Set the footer message and optional hint. */
function setStatus(text, hint = '') {
  el.statusText.textContent = text;
  el.statusHint.textContent = hint;
}

/** Return the currently open comic, or null for Unsorted. */
function currentComic() {
  return currentId === null ? null : state.comics.find((comic) => comic.id === currentId);
}

/** Return the pages in a library view. */
function pagesFor(comicId) {
  if (comicId === null) return state.unsorted;
  return state.comics.find((comic) => comic.id === comicId)?.pages || [];
}

/** Replace local state after a successful main-process mutation. */
function accept(nextState, keepView = true) {
  if (!nextState) return;
  state = nextState;
  if (keepView && currentId !== null && !state.comics.some((comic) => comic.id === currentId)) currentId = null;
  renderSidebar();
  openComic(currentId, false);
}

/** Run an IPC mutation and show its actionable error. */
async function mutate(action) {
  try {
    const nextState = await action();
    if (nextState) accept(nextState);
    return nextState;
  } catch (error) {
    setStatus('Action failed', error.message || String(error));
    return null;
  }
}

/** Render comic navigation and move destinations. */
function renderSidebar() {
  el.unsortedCount.textContent = state.unsorted.length;
  el.comicList.replaceChildren();
  const comics = state.comics.slice().sort((left, right) => {
    const comparison = comicSort === 'name'
      ? collator.compare(left.name, right.name)
      : left.pages.length - right.pages.length || collator.compare(left.name, right.name);
    return comparison * comicSortDirection;
  });
  el.btnSortComicsName.classList.toggle('active', comicSort === 'name');
  el.btnSortComicsLength.classList.toggle('active', comicSort === 'length');
  el.btnSortComicsName.textContent = `Name ${comicSort === 'name' && comicSortDirection < 0 ? 'Z-A' : 'A-Z'}`;
  el.btnSortComicsLength.textContent = `Pages ${comicSort === 'length' && comicSortDirection > 0 ? '↑' : '↓'}`;
  for (const comic of comics) {
    const button = document.createElement('button');
    button.className = `comic-row${comic.id === currentId ? ' active' : ''}`;
    button.dataset.comicId = comic.id;
    const name = document.createElement('span');
    name.textContent = comic.name;
    const count = document.createElement('b');
    count.textContent = comic.pages.length;
    button.append(name, count);
    el.comicList.appendChild(button);
  }
  document.querySelector('.comic-row[data-comic-id=""]').classList.toggle('active', currentId === null);
  el.btnRenameComic.disabled = currentId === null;
  el.btnDeleteComic.disabled = currentId === null;
  el.moveTarget.replaceChildren();
  const destinations = [{ id: null, name: 'Unsorted' }, ...state.comics];
  for (const destination of destinations.filter((entry) => entry.id !== currentId)) {
    const option = document.createElement('option');
    option.value = destination.id || '';
    option.textContent = destination.name;
    el.moveTarget.appendChild(option);
  }
}

/** Open a comic while preserving the old view's scroll position. */
function openComic(comicId, rememberScroll = true) {
  if (rememberScroll) scrollPositions.set(currentId, el.gridWrap.scrollTop);
  currentId = comicId;
  items = pagesFor(comicId).slice();
  selected.clear();
  anchorIndex = -1;
  preloadCache.clear();
  const comic = currentComic();
  el.viewName.textContent = comic?.name || 'Unsorted';
  if (currentId !== null) grouped = false;
  el.btnGroup.hidden = currentId !== null;
  el.btnAcceptAll.hidden = currentId !== null;
  el.btnGroup.classList.toggle('on', grouped);
  el.btnGroup.textContent = grouped ? 'Show normal order' : 'Group by filename';
  el.btnRenameFiles.disabled = !items.length || items.some((page) => !page.managed);
  renderSidebar();
  renderGrid();
  requestAnimationFrame(() => { el.gridWrap.scrollTop = scrollPositions.get(comicId) || 0; });
}

const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) loadThumb(entry.target.__page, entry.target.querySelector('img'));
}, { root: el.gridWrap, rootMargin: '700px 0px' });

/** Load one visible thumbnail, falling back to the original image. */
async function loadThumb(page, image) {
  if (page.missing || image.src || image.dataset.loading) return;
  image.dataset.loading = '1';
  const url = await api.thumb(page.path).catch(() => null) || await api.imageUrl(page.path).catch(() => null);
  delete image.dataset.loading;
  if (url && image.isConnected) image.src = url;
}

/** Create one selectable and draggable page tile. */
function makeTile(page, index) {
  const tile = document.createElement('div');
  tile.className = `tile${selected.has(page.id) ? ' selected' : ''}${page.missing ? ' missing' : ''}`;
  tile.tabIndex = 0;
  tile.draggable = true;
  tile.dataset.id = page.id;
  tile.__page = page;

  const frame = document.createElement('div');
  frame.className = 'frame';
  const image = document.createElement('img');
  image.alt = page.missing ? 'Missing image' : '';
  image.decoding = 'async';
  image.draggable = false;
  image.addEventListener('load', () => image.classList.add('ready'));
  if (page.missing) {
    const missing = document.createElement('span');
    missing.className = 'missing-label';
    missing.textContent = 'Missing';
    frame.append(image, missing);
  } else frame.appendChild(image);

  const badge = document.createElement('span');
  badge.className = 'idx';
  badge.textContent = index + 1;
  const caption = document.createElement('div');
  caption.className = 'cap';
  caption.textContent = page.name;
  caption.title = page.path;
  tile.append(frame, badge, caption);
  observer.observe(tile);
  return tile;
}

/** Return a filename reduced to the words most likely to identify its comic. */
function filenameKey(filename) {
  let name = filename.replace(/\.[^.]+$/, '').toLowerCase();
  const withoutIds = name.replace(/^(?:(?:[0-9a-f]{8}-[0-9a-f-]{27,}|\d{6,})[._-]+)+/i, '');
  if (withoutIds !== name && withoutIds.includes('_')) name = withoutIds.slice(withoutIds.indexOf('_') + 1);
  else name = withoutIds;
  const noise = new Set(['small', 'scaled', 'scale', 'rescaled', 'lowres', 'normal', 'complete', 'friendsonly', 'nofriends', 'female', 'male', 'intersex', 'f', 'm', 'final', 'commission']);
  const words = name.split(/[_\s-]+/);
  while (words.length && /^\d{1,4}$/.test(words.at(-1))) words.pop();
  return words.map((word) => word.replace(/\d+$/, '')).filter((word) => word && !noise.has(word)).join(' ') || 'other';
}

/** Calculate edit distance for conservative matching of cleaned filenames. */
function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    for (let column = 1; column <= right.length; column++) {
      current[column] = Math.min(current[column - 1] + 1, previous[column] + 1, previous[column - 1] + (left[row - 1] !== right[column - 1]));
    }
    previous = current;
  }
  return previous[right.length];
}

/** Group Unsorted pages by cleaned filename, merging only very similar keys. */
function filenameGroups() {
  const exact = new Map();
  items.forEach((page, index) => {
    const key = filenameKey(page.name);
    if (!exact.has(key)) exact.set(key, { key, pages: [], first: index });
    exact.get(key).pages.push(page);
  });
  const groups = [...exact.values()];
  const parent = groups.map((_group, index) => index);
  const find = (index) => parent[index] === index ? index : (parent[index] = find(parent[index]));
  for (let left = 0; left < groups.length; left++) {
    for (let right = left + 1; right < groups.length; right++) {
      const a = groups[left].key;
      const b = groups[right].key;
      if (Math.min(a.length, b.length) < 5) continue;
      const similarity = 1 - editDistance(a, b) / Math.max(a.length, b.length);
      if (similarity >= 0.82) parent[find(right)] = find(left);
    }
  }
  const merged = new Map();
  groups.forEach((group, index) => {
    const root = find(index);
    if (!merged.has(root)) merged.set(root, { keys: [], pages: [], first: group.first });
    const target = merged.get(root);
    target.keys.push(group.key);
    target.pages.push(...group.pages);
    target.first = Math.min(target.first, group.first);
  });
  const result = [];
  const singletons = [];
  let otherFirst = Infinity;
  for (const group of merged.values()) {
    group.pages.sort((a, b) => items.indexOf(a) - items.indexOf(b));
    if (group.pages.length === 1) {
      singletons.push(group.pages[0]);
      otherFirst = Math.min(otherFirst, group.first);
      continue;
    }
    const tokenLists = group.keys.map((key) => key.split(' '));
    const common = [];
    for (let index = 0; index < tokenLists[0].length && tokenLists.every((tokens) => tokens[index] === tokenLists[0][index]); index++) common.push(tokenLists[0][index]);
    result.push({ label: common.join(' ') || group.keys.sort((a, b) => a.length - b.length)[0], pages: group.pages, first: group.first });
  }
  if (singletons.length) result.push({ label: 'Other', pages: singletons, first: otherFirst });
  return result.sort((a, b) => a.first - b.first);
}

/** Create the visual sections used by grouped Unsorted mode. */
function renderGroups() {
  const fragment = document.createDocumentFragment();
  for (const group of filenameGroups()) {
    const section = document.createElement('section');
    section.className = 'filename-group';
    const heading = document.createElement('h2');
    const title = group.label.replace(/\b\w/g, (letter) => letter.toUpperCase());
    heading.textContent = title;
    const count = document.createElement('span');
    count.textContent = `${group.pages.length} pages`;
    heading.appendChild(count);
    if (group.label !== 'Other') {
      const accept = document.createElement('button');
      accept.className = 'accept-group';
      accept.type = 'button';
      accept.title = `Create or update ${title}`;
      accept.setAttribute('aria-label', `Move group into ${title}`);
      accept.textContent = '✓';
      accept.__group = { name: title, ids: group.pages.map((page) => page.id) };
      heading.appendChild(accept);
    }
    const grid = document.createElement('div');
    grid.className = 'group-grid';
    grid.append(...group.pages.map((page) => makeTile(page, items.indexOf(page))));
    section.append(heading, grid);
    fragment.appendChild(section);
  }
  el.grid.appendChild(fragment);
}

/** Render the current page grid and selection controls. */
function renderGrid() {
  observer.disconnect();
  el.grid.replaceChildren();
  el.grid.classList.toggle('grouped', grouped && currentId === null);
  if (grouped && currentId === null) renderGroups();
  else el.grid.append(...items.map(makeTile));
  const hasPages = items.length > 0;
  el.empty.hidden = hasPages;
  el.gridWrap.hidden = !hasPages;
  el.editTools.hidden = !hasPages;
  el.zoom.hidden = !hasPages;
  el.btnRead.hidden = !hasPages;
  updateSelectionTools();
  setStatus(`${items.length} page${items.length === 1 ? '' : 's'}`, hasPages ? 'click to select, double-click to read' : '');
}

/** Update tile selection styling and the move/remove controls. */
function updateSelectionTools() {
  for (const tile of el.grid.querySelectorAll('.tile')) tile.classList.toggle('selected', selected.has(tile.dataset.id));
  const count = selected.size;
  el.selectionTools.hidden = count === 0;
  el.selectionCount.textContent = `${count} selected`;
  el.btnMove.hidden = !el.moveTarget.options.length;
  el.moveTarget.hidden = !el.moveTarget.options.length;
  el.btnRemove.hidden = !items.some((page) => selected.has(page.id) && page.missing);
}

/** Apply click, Ctrl-click, and Shift-click selection semantics. */
function selectAt(index, event) {
  if (event.shiftKey && anchorIndex >= 0) {
    if (!event.ctrlKey) selected.clear();
    const [start, end] = [anchorIndex, index].sort((a, b) => a - b);
    for (let cursor = start; cursor <= end; cursor++) selected.add(items[cursor].id);
  } else if (event.ctrlKey || event.metaKey) {
    const id = items[index].id;
    selected.has(id) ? selected.delete(id) : selected.add(id);
    anchorIndex = index;
  } else {
    selected.clear();
    selected.add(items[index].id);
    anchorIndex = index;
  }
  updateSelectionTools();
}

/** Save the current item order. */
async function saveOrder() {
  await api.saveOrder(currentId, items.map((page) => page.id)).catch((error) => setStatus('Could not save order', error.message));
}

/** Reorder the dragged selection before the target tile. */
function dropBefore(targetId) {
  const moving = new Set(draggedIds);
  if (moving.has(targetId)) return;
  const dragged = items.filter((page) => moving.has(page.id));
  const remaining = items.filter((page) => !moving.has(page.id));
  let index = remaining.findIndex((page) => page.id === targetId);
  if (index < 0) index = remaining.length;
  remaining.splice(index, 0, ...dragged);
  items = remaining;
  const backing = pagesFor(currentId);
  backing.splice(0, backing.length, ...items);
  renderGrid();
  saveOrder();
}

el.grid.addEventListener('click', async (event) => {
  const accept = event.target.closest('.accept-group');
  if (accept) {
    const group = accept.__group;
    accept.disabled = true;
    if (!await mutate(() => api.acceptGroup(group.name, group.ids))) accept.disabled = false;
    return;
  }
  const tile = event.target.closest('.tile');
  if (tile) selectAt(items.findIndex((page) => page.id === tile.dataset.id), event);
});
el.grid.addEventListener('dblclick', (event) => {
  const tile = event.target.closest('.tile');
  if (tile) openViewer(items.findIndex((page) => page.id === tile.dataset.id));
});
el.grid.addEventListener('dragstart', (event) => {
  const tile = event.target.closest('.tile');
  if (!tile) return;
  draggedIds = selected.has(tile.dataset.id) ? items.filter((page) => selected.has(page.id)).map((page) => page.id) : [tile.dataset.id];
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', tile.dataset.id);
});
el.grid.addEventListener('dragover', (event) => { if (event.target.closest('.tile')) event.preventDefault(); });
el.grid.addEventListener('drop', (event) => {
  const tile = event.target.closest('.tile');
  if (!tile) return;
  event.preventDefault();
  dropBefore(tile.dataset.id);
});

/** Return a full-image URL, with a small reader cache. */
async function urlFor(index) {
  const page = items[index];
  if (!page || page.missing) return null;
  if (!preloadCache.has(page.path)) preloadCache.set(page.path, await api.imageUrl(page.path));
  return preloadCache.get(page.path);
}

/** Display one page in the full-screen reader. */
async function showPage(index) {
  if (index < 0 || index >= items.length) return;
  viewerIndex = index;
  const url = await urlFor(index);
  if (viewerIndex !== index || !url) return;
  el.viewerImg.src = url;
  el.magnifier.hidden = true;
  el.viewerName.textContent = items[index].name;
  el.viewerCount.textContent = `${index + 1} / ${items.length}`;
}

/** Open the reader at a valid page. */
function openViewer(index) {
  if (!items.length) return;
  el.viewer.hidden = false;
  showPage(Math.max(0, index));
}

/** Close the full-screen reader. */
function closeViewer() {
  el.readerZoom.value = '1';
  applyReaderZoom();
  el.viewer.hidden = true;
  el.viewerImg.removeAttribute('src');
  el.magnifier.hidden = true;
  viewerIndex = -1;
}

/** Apply reader zoom relative to the page's current fit-to-window size. */
function applyReaderZoom() {
  const zoom = Number(el.readerZoom.value);
  el.readerZoomValue.textContent = `${zoom}x`;
  el.viewer.classList.toggle('zoomed', zoom !== 1);
  if (zoom === 1) {
    el.viewerPage.style.width = '';
    el.viewerPage.style.height = '';
    el.viewerImg.style.width = '';
    el.viewerImg.style.height = '';
    el.viewerScroll.scrollTo(0, 0);
    return;
  }
  if (!el.viewerImg.naturalWidth || !el.viewerImg.naturalHeight) return;
  const viewportWidth = el.viewerScroll.clientWidth;
  const viewportHeight = el.viewerScroll.clientHeight;
  const fit = Math.min(1, viewportWidth / el.viewerImg.naturalWidth, viewportHeight / el.viewerImg.naturalHeight);
  const width = el.viewerImg.naturalWidth * fit * zoom;
  const height = el.viewerImg.naturalHeight * fit * zoom;
  el.viewerPage.style.width = `${Math.max(viewportWidth, width)}px`;
  el.viewerPage.style.height = `${Math.max(viewportHeight, height)}px`;
  el.viewerImg.style.width = `${width}px`;
  el.viewerImg.style.height = `${height}px`;
  el.viewerScroll.scrollTo(0, 0);
}

/** Update the fixed lens with the page pixels surrounding the pointer. */
function updateMagnifier(event) {
  if (!magnifierEnabled || !el.viewerImg.src) {
    el.magnifier.hidden = true;
    return;
  }
  const image = el.viewerImg.getBoundingClientRect();
  const inside = event.clientX >= image.left && event.clientX <= image.right && event.clientY >= image.top && event.clientY <= image.bottom;
  if (!inside) {
    el.magnifier.hidden = true;
    return;
  }
  const radius = Number(el.magnifierRadius.value);
  const x = event.clientX - image.left;
  const y = event.clientY - image.top;
  el.magnifier.style.setProperty('--lens-radius', `${radius}px`);
  el.magnifier.style.backgroundImage = `url("${el.viewerImg.src}")`;
  el.magnifier.style.backgroundSize = `${image.width * 2}px ${image.height * 2}px`;
  el.magnifier.style.backgroundPosition = `${radius - x * 2}px ${radius - y * 2}px`;
  el.magnifier.hidden = false;
}

el.navPrev.addEventListener('click', () => showPage(viewerIndex - 1));
el.navNext.addEventListener('click', () => showPage(viewerIndex + 1));
el.btnClose.addEventListener('click', closeViewer);
el.readerZoom.addEventListener('input', applyReaderZoom);
el.viewerImg.addEventListener('load', applyReaderZoom);
el.btnMagnifier.addEventListener('click', () => {
  magnifierEnabled = !magnifierEnabled;
  el.btnMagnifier.classList.toggle('on', magnifierEnabled);
  el.btnMagnifier.setAttribute('aria-pressed', String(magnifierEnabled));
  el.magnifierRadius.hidden = !magnifierEnabled;
  if (!magnifierEnabled) el.magnifier.hidden = true;
});
el.magnifierRadius.addEventListener('input', () => {
  el.magnifier.style.setProperty('--lens-radius', `${el.magnifierRadius.value}px`);
});
el.viewer.addEventListener('pointermove', updateMagnifier);
el.viewer.addEventListener('pointerleave', () => { el.magnifier.hidden = true; });
el.viewer.addEventListener('wheel', (event) => {
  if (Number(el.readerZoom.value) === 1) {
    showPage(viewerIndex + (event.deltaY > 0 ? 1 : -1));
    return;
  }
  event.preventDefault();
  if (event.shiftKey) el.viewerScroll.scrollLeft += event.deltaY || event.deltaX;
  else {
    el.viewerScroll.scrollTop += event.deltaY;
    el.viewerScroll.scrollLeft += event.deltaX;
  }
}, { passive: false });

document.getElementById('sidebar').addEventListener('click', (event) => {
  const row = event.target.closest('.comic-row');
  if (row) openComic(row.dataset.comicId || null);
});

/** Select a comic-list sort, reversing it when the active button is clicked again. */
function setComicSort(sort) {
  if (comicSort === sort) comicSortDirection *= -1;
  else {
    comicSort = sort;
    comicSortDirection = sort === 'name' ? 1 : -1;
  }
  renderSidebar();
}

el.btnSortComicsName.addEventListener('click', () => setComicSort('name'));
el.btnSortComicsLength.addEventListener('click', () => setComicSort('length'));

let saveComicName = null;

/** Show the sidebar editor used to create or rename a comic. */
function showNameEditor(initialName, save) {
  saveComicName = save;
  el.comicName.value = initialName;
  el.nameEditor.hidden = false;
  el.comicName.focus();
  el.comicName.select();
}

/** Close and reset the sidebar comic-name editor. */
function closeNameEditor() {
  el.nameEditor.hidden = true;
  saveComicName = null;
}

el.nameEditor.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!saveComicName || !el.comicName.value.trim()) return;
  if (await mutate(() => saveComicName(el.comicName.value))) closeNameEditor();
});
el.btnCancelName.addEventListener('click', closeNameEditor);
el.btnImport.addEventListener('click', () => mutate(() => api.importPages()));
el.btnImport2.addEventListener('click', () => mutate(() => api.importPages()));
el.btnAdd.addEventListener('click', () => showNameEditor('', (name) => api.createComic(name)));
el.btnRenameComic.addEventListener('click', () => {
  const comic = currentComic();
  showNameEditor(comic.name, (name) => api.renameComic(comic.id, name));
});
el.btnDeleteComic.addEventListener('click', () => mutate(() => api.deleteComic(currentId)));
el.btnMove.addEventListener('click', async () => {
  const destination = el.moveTarget.value || null;
  const next = await mutate(() => api.movePages(currentId, destination, [...selected]));
  if (next) selected.clear();
});
el.btnRemove.addEventListener('click', () => {
  const missingIds = items.filter((page) => page.missing && selected.has(page.id)).map((page) => page.id);
  if (missingIds.length && confirm(`Remove ${missingIds.length} missing reference${missingIds.length === 1 ? '' : 's'}?`)) mutate(() => api.removePages(currentId, missingIds));
});
el.btnSort.addEventListener('click', () => {
  items.sort((a, b) => collator.compare(a.name, b.name));
  pagesFor(currentId).splice(0, items.length, ...items);
  renderGrid();
  saveOrder();
});
el.btnReverse.addEventListener('click', () => {
  items.reverse();
  pagesFor(currentId).splice(0, items.length, ...items);
  renderGrid();
  saveOrder();
});
el.btnGroup.addEventListener('click', () => {
  grouped = !grouped;
  el.btnGroup.classList.toggle('on', grouped);
  el.btnGroup.textContent = grouped ? 'Show normal order' : 'Group by filename';
  renderGrid();
});
el.btnAcceptAll.addEventListener('click', async () => {
  const groups = filenameGroups()
    .filter((group) => group.label !== 'Other')
    .map((group) => ({
      name: group.label.replace(/\b\w/g, (letter) => letter.toUpperCase()),
      ids: group.pages.map((page) => page.id)
    }));
  if (!groups.length) return setStatus('No filename groups found');
  el.btnAcceptAll.disabled = true;
  await mutate(() => api.acceptAllGroups(groups));
  el.btnAcceptAll.disabled = false;
});
el.btnRenameFiles.addEventListener('click', () => mutate(() => api.renameToOrder(currentId)));
el.btnRead.addEventListener('click', () => openViewer(selected.size ? items.findIndex((page) => selected.has(page.id)) : 0));
el.zoom.addEventListener('input', () => el.grid.style.setProperty('--tile', `${el.zoom.value}px`));

window.addEventListener('keydown', (event) => {
  if (!el.viewer.hidden) {
    if (event.key === 'Escape') closeViewer();
    else if (['ArrowRight', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); showPage(viewerIndex + 1); }
    else if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); showPage(viewerIndex - 1); }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && items.length) {
    event.preventDefault();
    selected = new Set(items.map((page) => page.id));
    updateSelectionTools();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); mutate(() => api.importPages()); }
  if (event.key === 'Enter' && items.length) openViewer(selected.size ? items.findIndex((page) => selected.has(page.id)) : 0);
});

api.library().then(accept).catch((error) => setStatus('Could not load library', error.message));
