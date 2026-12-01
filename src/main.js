'use strict';

const { app, BrowserWindow, dialog, ipcMain, protocol, net, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const { registerWindowControlHandlers, attachMacWindowControls } = require('./window-controls');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.bmp', '.avif', '.tif', '.tiff']);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const COMICS_DIR = path.join(PROJECT_ROOT, 'comics');
const UNSORTED_DIR = path.join(COMICS_DIR, 'Unsorted');
const THUMB_WIDTH = 420;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const allowedRoots = new Set();
let thumbDir;
let win;
let library;

protocol.registerSchemesAsPrivileged([
  { scheme: 'comic', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

/** Convert an absolute local path to the app's restricted image URL. */
function toComicUrl(absPath) {
  return `comic://local/${encodeURIComponent(pathToFileURL(path.resolve(absPath)).toString())}`;
}

/** Convert an app image URL back to an absolute local path on Windows or Linux. */
function fromComicUrl(url) {
  return fileURLToPath(decodeURIComponent(new URL(url).pathname.slice(1)));
}

/** Return whether a file is inside an explicitly permitted directory. */
function isAllowed(absPath) {
  const target = path.resolve(absPath);
  for (const root of allowedRoots) {
    const rel = path.relative(root, target);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  }
  return false;
}

/** Create the on-disk library layout and load its metadata. */
async function loadLibrary() {
  await Promise.all([
    fs.mkdir(DATA_DIR, { recursive: true }),
    fs.mkdir(UNSORTED_DIR, { recursive: true })
  ]);
  try {
    const parsed = JSON.parse(await fs.readFile(LIBRARY_FILE, 'utf8'));
    library = parsed.version === 1 && Array.isArray(parsed.comics) && Array.isArray(parsed.unsorted)
      ? parsed
      : null;
  } catch {
    library = null;
  }
  if (!library) {
    library = { version: 1, comics: [], unsorted: [] };
    await saveLibrary();
  }
  await refreshAllowedRoots();
}

/** Persist the complete library atomically. */
async function saveLibrary() {
  const temp = `${LIBRARY_FILE}.tmp`;
  await fs.writeFile(temp, JSON.stringify(library, null, 2), 'utf8');
  await fs.rename(temp, LIBRARY_FILE);
}

/** Allow image reads only from project storage, thumbnails, and referenced file parents. */
async function refreshAllowedRoots() {
  allowedRoots.clear();
  allowedRoots.add(path.resolve(COMICS_DIR));
  allowedRoots.add(path.resolve(thumbDir));
  for (const page of allPages()) allowedRoots.add(path.dirname(pagePath(page)));
}

/** Return every page currently known to the library. */
function allPages() {
  return library.unsorted.concat(...library.comics.map((comic) => comic.pages));
}

/** Resolve a stored page path. Managed paths are relative to the project root. */
function pagePath(page) {
  return page.managed ? path.join(PROJECT_ROOT, page.path) : page.path;
}

/** Return a renderer-safe snapshot with resolved paths and missing-file flags. */
async function librarySnapshot() {
  const present = new Map(await Promise.all(allPages().map(async (page) => [page.id, Boolean(await fs.stat(pagePath(page)).catch(() => null))])));
  const expose = (page) => ({ ...page, path: pagePath(page), missing: !present.get(page.id) });
  return {
    root: PROJECT_ROOT,
    unsorted: library.unsorted.map(expose),
    comics: library.comics.map((comic) => ({ id: comic.id, name: comic.name, pages: comic.pages.map(expose) }))
  };
}

/** Find a comic page list, using null for Unsorted. */
function pageList(comicId) {
  if (comicId === null) return library.unsorted;
  const comic = library.comics.find((entry) => entry.id === comicId);
  if (!comic) throw new Error('Comic not found.');
  return comic.pages;
}

/** Validate a comic name for both display and directory use. */
function validateComicName(name, exceptId = null) {
  const clean = String(name || '').trim();
  if (!clean || clean === '.' || clean === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(clean)) throw new Error('Enter a valid folder name.');
  if (clean.toLowerCase() === 'unsorted') throw new Error('Unsorted is reserved.');
  if (library.comics.some((comic) => comic.id !== exceptId && comic.name.toLowerCase() === clean.toLowerCase())) throw new Error('A comic with that name already exists.');
  return clean;
}

/** Return a non-conflicting destination path while preserving the extension. */
async function uniquePath(dir, filename) {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  let candidate = path.join(dir, filename);
  for (let n = 2; fss.existsSync(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}

/** Expand selected files and directories into a naturally sorted image list. */
async function expandImportPaths(selected) {
  const files = [];
  for (const selectedPath of selected) {
    const stat = await fs.stat(selectedPath).catch(() => null);
    if (!stat) continue;
    if (stat.isFile() && IMAGE_EXT.has(path.extname(selectedPath).toLowerCase())) files.push(selectedPath);
    if (stat.isDirectory()) {
      const entries = await fs.readdir(selectedPath, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && IMAGE_EXT.has(path.extname(entry.name).toLowerCase())) files.push(path.join(selectedPath, entry.name));
      }
    }
  }
  return [...new Set(files.map((file) => path.resolve(file)))].sort((a, b) => collator.compare(path.basename(a), path.basename(b)) || collator.compare(a, b));
}

/** Move a file, copying then deleting when source and destination use different filesystems. */
async function moveFile(source, destination) {
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination);
    try {
      await fs.unlink(source);
    } catch (unlinkError) {
      await fs.rm(destination, { force: true });
      throw unlinkError;
    }
  }
}

/** Import selected images as references or move them into project storage. */
async function importPages() {
  const result = await dialog.showOpenDialog(win, {
    title: 'Import comic pages',
    properties: ['openFile', 'openDirectory', 'multiSelections'],
    filters: [{ name: 'Images', extensions: [...IMAGE_EXT].map((ext) => ext.slice(1)) }]
  });
  if (result.canceled) return null;
  const files = await expandImportPaths(result.filePaths);
  if (!files.length) return librarySnapshot();
  const choice = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Reference originals', 'Move into project', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    title: 'Import storage',
    message: `Import ${files.length} image${files.length === 1 ? '' : 's'}?`,
    detail: 'References leave originals where they are. Moving stores them under comics/Unsorted.'
  });
  if (choice.response === 2) return null;
  for (const source of files) {
    let storedPath = source;
    const managed = choice.response === 1;
    if (managed) {
      const destination = await uniquePath(UNSORTED_DIR, path.basename(source));
      await moveFile(source, destination);
      storedPath = path.relative(PROJECT_ROOT, destination);
    }
    library.unsorted.push({ id: crypto.randomUUID(), name: path.basename(storedPath), path: storedPath, managed });
  }
  await saveLibrary();
  await refreshAllowedRoots();
  return librarySnapshot();
}

/** Move selected pages to another comic and move managed files with them. */
async function movePages(sourceId, destinationId, ids, includeSnapshot = true) {
  if (sourceId === destinationId) return includeSnapshot ? librarySnapshot() : null;
  const source = pageList(sourceId);
  const destination = pageList(destinationId);
  const selected = new Set(ids);
  const moving = source.filter((page) => selected.has(page.id));
  if (!moving.length) return includeSnapshot ? librarySnapshot() : null;
  const destinationDir = destinationId === null
    ? UNSORTED_DIR
    : path.join(COMICS_DIR, library.comics.find((comic) => comic.id === destinationId).name);
  await fs.mkdir(destinationDir, { recursive: true });
  for (const page of moving) {
    if (!page.managed) continue;
    const target = await uniquePath(destinationDir, path.basename(page.path));
    await fs.rename(pagePath(page), target);
    page.path = path.relative(PROJECT_ROOT, target);
    page.name = path.basename(target);
  }
  source.splice(0, source.length, ...source.filter((page) => !selected.has(page.id)));
  destination.push(...moving);
  await saveLibrary();
  await refreshAllowedRoots();
  return includeSnapshot ? librarySnapshot() : null;
}

/** Create or reuse a comic and move an inferred Unsorted group into it. */
async function acceptGroup(name, ids, includeSnapshot = true) {
  let comic = library.comics.find((entry) => entry.name.toLowerCase() === String(name).toLowerCase());
  const created = !comic;
  if (created) {
    const clean = validateComicName(name);
    comic = { id: crypto.randomUUID(), name: clean, pages: [] };
    library.comics.push(comic);
  }
  try {
    return await movePages(null, comic.id, ids, includeSnapshot);
  } catch (error) {
    if (created) library.comics = library.comics.filter((entry) => entry.id !== comic.id);
    throw error;
  }
}

/** Generate a cached thumbnail without exposing arbitrary filesystem reads. */
async function makeThumb(file) {
  if (!isAllowed(file) || !await fs.stat(file).catch(() => null)) return null;
  const stat = await fs.stat(file);
  const key = crypto.createHash('sha1').update(`${path.resolve(file)}|${stat.size}|${stat.mtimeMs}|${THUMB_WIDTH}`).digest('hex');
  const output = path.join(thumbDir, `${key}.jpg`);
  if (fss.existsSync(output)) return toComicUrl(output);
  const image = nativeImage.createFromPath(file);
  if (image.isEmpty()) return null;
  const size = image.getSize();
  const thumbnail = size.width > THUMB_WIDTH ? image.resize({ width: THUMB_WIDTH, quality: 'good' }) : image;
  await fs.writeFile(output, thumbnail.toJPEG(74));
  return toComicUrl(output);
}

/** Rename managed pages to their current numeric order without collisions. */
async function renameToOrder(comicId) {
  const pages = pageList(comicId);
  if (!pages.length || pages.some((page) => !page.managed)) throw new Error('All pages must be stored in the project.');
  const confirmed = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Rename files', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `Rename ${pages.length} files to match the current order?`
  });
  if (confirmed.response !== 0) return null;
  const pad = String(pages.length).length;
  const currentPaths = new Set(pages.map((page) => path.resolve(pagePath(page))));
  const targets = pages.map((page, index) => {
    const ext = path.extname(page.name);
    const base = path.basename(page.name, ext).replace(/^\d+\s*[-_.)\]]*\s*/, '') || path.basename(page.name, ext);
    return path.join(path.dirname(pagePath(page)), `${String(index + 1).padStart(pad, '0')}_${base}${ext}`);
  });
  if (new Set(targets.map((target) => path.resolve(target))).size !== targets.length) throw new Error('The new filenames would conflict.');
  for (const target of targets) {
    if (fss.existsSync(target) && !currentPaths.has(path.resolve(target))) throw new Error(`A file named ${path.basename(target)} already exists.`);
  }
  const stamp = crypto.randomBytes(4).toString('hex');
  const temps = [];
  for (let index = 0; index < pages.length; index++) {
    const temp = path.join(path.dirname(pagePath(pages[index])), `.__reorder_${stamp}_${index}`);
    await fs.rename(pagePath(pages[index]), temp);
    temps.push(temp);
  }
  for (let index = 0; index < pages.length; index++) {
    await fs.rename(temps[index], targets[index]);
    pages[index].path = path.relative(PROJECT_ROOT, targets[index]);
    pages[index].name = path.basename(targets[index]);
  }
  await saveLibrary();
  return librarySnapshot();
}

/** Window frame per platform: native on Linux, custom buttons on macOS, an overlay on Windows. */
function titleBarOptions() {
  if (process.platform === 'linux') return {};
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden' };
  return { titleBarStyle: 'hidden', titleBarOverlay: { color: '#1a1c21', symbolColor: '#8b919c', height: 44 } };
}

/** Create the application window. */
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 840, minWidth: 800, minHeight: 520, show: false,
    backgroundColor: '#1a1c21',
    ...titleBarOptions(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  if (process.platform === 'darwin') attachMacWindowControls(win);
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  thumbDir = path.join(app.getPath('userData'), 'thumbs');
  await fs.mkdir(thumbDir, { recursive: true });
  await loadLibrary();
  protocol.handle('comic', async (request) => {
    try {
      const file = fromComicUrl(request.url);
      if (!isAllowed(file)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

registerWindowControlHandlers();
ipcMain.handle('library', () => librarySnapshot());
ipcMain.handle('import-pages', () => importPages());
ipcMain.handle('create-comic', async (_event, name) => {
  const clean = validateComicName(name);
  const comic = { id: crypto.randomUUID(), name: clean, pages: [] };
  library.comics.push(comic);
  await fs.mkdir(path.join(COMICS_DIR, clean), { recursive: true });
  await saveLibrary();
  return librarySnapshot();
});
ipcMain.handle('rename-comic', async (_event, id, name) => {
  const comic = library.comics.find((entry) => entry.id === id);
  if (!comic) throw new Error('Comic not found.');
  const clean = validateComicName(name, id);
  if (comic.name !== clean) {
    const oldDir = path.join(COMICS_DIR, comic.name);
    const newDir = path.join(COMICS_DIR, clean);
    if (fss.existsSync(oldDir)) await fs.rename(oldDir, newDir);
    for (const page of comic.pages.filter((entry) => entry.managed)) page.path = path.relative(PROJECT_ROOT, path.join(newDir, path.basename(page.path)));
    comic.name = clean;
    await saveLibrary();
  }
  return librarySnapshot();
});
ipcMain.handle('delete-comic', async (_event, id) => {
  const comic = library.comics.find((entry) => entry.id === id);
  if (!comic) throw new Error('Comic not found.');
  const answer = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Delete comic', 'Cancel'], defaultId: 1, cancelId: 1,
    message: `Delete "${comic.name}"?`, detail: 'Its pages will return to Unsorted. No images will be deleted.'
  });
  if (answer.response !== 0) return null;
  await movePages(id, null, comic.pages.map((page) => page.id));
  library.comics = library.comics.filter((entry) => entry.id !== id);
  await fs.rm(path.join(COMICS_DIR, comic.name), { recursive: true, force: true });
  await saveLibrary();
  return librarySnapshot();
});
ipcMain.handle('move-pages', (_event, sourceId, destinationId, ids) => movePages(sourceId, destinationId, ids));
ipcMain.handle('accept-group', (_event, name, ids) => acceptGroup(name, ids));
ipcMain.handle('accept-all-groups', async (_event, groups) => {
  for (const group of groups) await acceptGroup(group.name, group.ids, false);
  return librarySnapshot();
});
ipcMain.handle('save-order', async (_event, comicId, ids) => {
  const pages = pageList(comicId);
  const byId = new Map(pages.map((page) => [page.id, page]));
  if (ids.length !== pages.length || ids.some((id) => !byId.has(id))) throw new Error('Page order is invalid.');
  pages.splice(0, pages.length, ...ids.map((id) => byId.get(id)));
  await saveLibrary();
  return true;
});
ipcMain.handle('remove-pages', async (_event, comicId, ids) => {
  const pages = pageList(comicId);
  const remove = new Set(ids);
  pages.splice(0, pages.length, ...pages.filter((page) => !remove.has(page.id)));
  await saveLibrary();
  await refreshAllowedRoots();
  return librarySnapshot();
});
ipcMain.handle('rename-to-order', (_event, comicId) => renameToOrder(comicId));
ipcMain.handle('thumb', (_event, file) => makeThumb(file));
ipcMain.handle('image-url', async (_event, file) => isAllowed(file) && await fs.stat(file).catch(() => null) ? toComicUrl(file) : null);
ipcMain.handle('reveal', (_event, target) => isAllowed(target) ? (shell.showItemInFolder(target), true) : false);
