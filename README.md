# Comic Reorder

An Electron app for managing, sorting, and reading several comics from one library.

![Comic library grid](docs/screenshots/library.png)

| Group Unsorted pages by filename | Reader with magnifier |
| --- | --- |
| ![Unsorted pages grouped by filename](docs/screenshots/group-by-filename.png) | ![Reader with magnifier lens](docs/screenshots/reader.png) |

Screenshots use generated placeholder pages.

## Run on Linux

Install Node.js and npm, then run:

```sh
npm install
npm start
```

This project supports development launch on Linux. It does not include AppImage, deb, or rpm packaging.

## Library

The app creates these paths in the project root:

```text
data/library.json     comic membership, page order, and source paths
comics/Unsorted/      imported pages moved into the project
comics/<comic name>/  managed pages assigned to each comic
```

`data/library.json` is authoritative. Back it up with the `comics/` folder if you use managed images. Both folders are listed in `.gitignore`, so your library is never committed.

## Using it

- Create, rename, select, or delete comics in the left sidebar.
- Import multiple images or folders. Folder imports scan the selected folder's top level.
- Choose **Reference originals** to leave source files untouched, or **Move into project** to place them under `comics/Unsorted/`.
- Click a page to select it. Ctrl-click toggles a page, Shift-click selects a range, and Ctrl+A selects every page in the current view.
- Choose a destination in the footer and click **Move selected**. Moved pages append to that comic.
- In Unsorted, toggle **Group by filename** to show likely comic runs as labeled sections. This view does not change membership or saved order.
- Drag a page or selected group onto another page to reorder it.
- Double-click a page, press Enter, or click **Read** to open the reader.
- The reader zoom slider enlarges pages from 1x to 4x. At 1x the wheel changes pages; above 1x it scrolls the current page. Shift+wheel scrolls horizontally.
- In the reader, enable **Magnifier** to show a fixed 2x lens on the left. The adjacent slider changes its radius.

Deleting a comic returns its pages to Unsorted. Managed files move to `comics/Unsorted/`; external references stay where they are. Missing external files remain visible until you select and remove their broken references.

**Rename to order** is available only when every page in the current comic is managed by the project. It adds numeric filename prefixes so other apps see the same order.

Supported image extensions: jpg, jpeg, png, gif, webp, bmp, avif, tif, and tiff.
