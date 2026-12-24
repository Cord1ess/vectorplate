# vectorplate

**See Adobe Illustrator files in the browser as the press will print them: ink by ink, straight from Illustrator's own data.**

![A sunset poster with all its inks, and beside it the cyan, magenta, yellow, black and spot orange plates it is made of](.github/plates.png)

- **Every ink by itself.** Cyan, magenta, yellow, black and up to 12 spot inks, with overprint, ink readings and too much ink marked. We went through some 25 npm packages that open `.ai`, EPS or PDF files, and found no other that draws Illustrator's own data this way.
- **Fast where it counts.** The first artboard of a 207 MB print file is there in 3.6 seconds. pdf.js takes 29, and MuPDF.js runs out of memory. [MuPDF.js is quicker on some files](#compared-with-other-libraries).
- **Close to Illustrator.** 212 of our 224 test files come out within 1% of Illustrator's own export.
- **Small and private.** 125 kB, no dependencies and no server: a design never leaves the browser.

```sh
npm install vectorplate
```

Use it in one of two ways.

**A ready-made view**, with pan, zoom, touch and keyboard, and no buttons or styling of its own:

```js
import { createViewer } from 'vectorplate/viewer';

const viewer = createViewer(document.querySelector('#design')); // an element with a width and a height
viewer.open(file); // a File, a Blob or a URL
```

**Only the engine**, for [a view of your own](#a-view-of-your-own):

```js
import { DesignSession } from 'vectorplate';
```

The ready-made view is loaded only if you import it, and adds about 3 kB.

## Why

An `.ai` file holds the design twice: as Illustrator's own data, and as an optional PDF page for other programs. PDF viewers can only show the page. vectorplate reads Illustrator's own data, so it also:

- opens `.ai` files saved without the PDF page, and EPS files
- lists layers, artboards, fonts, inks and used colours, and hides or shows layers
- shows colours through the press profile inside the file
- counts what it could not draw, so nothing goes missing in silence

Reading and drawing happen in a worker, so the page stays free. From a URL, only the parts it needs are fetched when the server allows range requests.

## Compared with other libraries

|                                              | vectorplate | [pdf.js](https://github.com/mozilla/pdf.js) | [MuPDF.js](https://github.com/ArtifexSoftware/mupdf.js) | [ai-file](https://github.com/goncalveslucasv/ai-file) |
| -------------------------------------------- | ----------- | ------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------- |
| What it draws                                | Own data    | PDF page                                    | PDF page                                                | Own data                                              |
| Within 1% of Illustrator, of 224 `.ai` files | **212**     | 174                                         | 167                                                     | 26                                                    |
| `.ai` without a PDF page                     | Yes         | No                                          | No                                                      | Yes                                                   |
| Download, gzip                               | 125 kB      | 514 kB                                      | 4.8 MB                                                  | 395 kB                                                |
| Licence                                      | MIT         | Apache-2.0                                  | AGPL or commercial                                      | MIT                                                   |

Time from a URL to the whole first artboard, 1800 pixels wide:

| `.ai` file                             | vectorplate | pdf.js | MuPDF.js      | ai-file   |
| -------------------------------------- | ----------- | ------ | ------------- | --------- |
| 1.2 MB, one path with many holes       | **0.04 s**  | 0.12 s | 0.05 s        | 0.10 s    |
| 1.3 MB, styled text                    | 0.06 s      | 0.15 s | **0.03 s**    | 0.11 s    |
| 1.7 MB, 10,000 shapes                  | 0.19 s      | 0.23 s | **0.17 s**    | 0.27 s    |
| 53 MB, one 16-megapixel picture        | **0.5 s**   | 1.4 s  | 0.8 s         | 0.9 s     |
| 83 MB, print design, many pictures     | 2.3 s       | 3.7 s  | **2.2 s**     | over 60 s |
| 152 MB, print design, many pictures    | **1.5 s**   | 3.0 s  | 1.6 s         | failed    |
| 36 MB, print design, meshes and glows  | **2.3 s**   | 9.7 s  | 8.4 s         | failed    |
| 207 MB, print design, meshes and glows | **3.6 s**   | 28.8 s | out of memory | failed    |

In short: vectorplate is ahead of pdf.js and ai-file on every file here, and well ahead of all of them on heavy print artwork. MuPDF.js is quicker on styled text, and slightly on many small shapes and on one of the two designs full of pictures. For that it loads 4.8 MB first. MuPDF.js and pdf.js also open PDFs, and ai-file can edit and save, which vectorplate cannot.

We measured this ourselves, and the 224 files are the ones we test with, which favours us. The times are medians of repeated opens, after each library was loaded, in headless Chromium 151 without a graphics card, on a laptop with an Intel Core Ultra 5 125H and 16 GB of memory, with pdfjs-dist 6.5.438, mupdf 1.28.6 and ai-file 0.1.0. `limits/compare.mjs` runs it again on your own files:

```sh
mkdir ../others && cd ../others && npm init -y && npm install pdfjs-dist mupdf ai-file
cd ../vectorplate
node limits/compare.mjs "one.ai,two.ai" --folder path/to/files --others ../others
```

## A view of your own

`createViewer` is a thin layer over the engine, which you can use by itself:

```js
import { DesignSession, defaultLook, overviewOf } from 'vectorplate';

const session = new DesignSession(file); // a File, a Blob or a URL
let info;

session.subscribe(() => {
  const state = session.snapshot();
  if (state.status === 'failed') console.error(state.code, state.message);
  if (state.status !== 'ready' || info) return;
  info = state.info; // artboards, layers, inks, fonts, colors, unsupported, warnings
  const look = defaultLook(info); // or togglePlate(defaultLook(info), 3) to leave out black
  session.draw('overview', overviewOf(info.artboards[0], 1600), look);
});

session.onFrame('overview', ({ bitmap }) => {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
});

// when finished: frees the memory
session.close();
```

The types say what each field and option means, so your editor shows it.

- **Fonts.** Most designs bring the letter shapes they use. For one that does not, pass files as `fonts: [{ name: 'Inter-Bold', source: '/fonts/Inter-Bold.ttf' }]` to `createViewer`, or in the options, the third argument of `DesignSession`.
- **Memory.** A design may take about 1 GB. `{ memory: 2048 }` in the options, in megabytes, allows more. In a design that needs more than it may take, very large pictures show soft at first when you zoom in, then sharp.
- **Your own press.** `{ profile: '/profiles/my-printer.icc' }` shows designs without a press profile for that press. `info.press` says which one is used.
- **Errors.** A design that does not open gives a `code` such as `not-a-design`, `damaged` or `too-large`, beside a message for the person looking.
- **A faster first open.** `prepare()` starts the worker before there is a file. `createViewer` does it by itself.
- **Security policy.** The worker needs no setup. A site that forbids `blob:` workers can host `vectorplate/worker.js` itself and pass `() => new Worker('/my/worker.js', { type: 'module' })` as the `worker` option, or as the second argument of `DesignSession`. A few kilobytes of WebAssembly speed up large designs; where `script-src` lacks `'wasm-unsafe-eval'`, the same work is done in JavaScript.

## What it opens

| File                                  | Read from                                              |
| ------------------------------------- | ------------------------------------------------------ |
| `.ai` from Illustrator 3 to 2026 (30) | Illustrator's own data                                 |
| EPS saved by Illustrator              | Illustrator's own data if present, else its PostScript |
| EPS from other programs               | Its PostScript                                         |
| Cut off or damaged files              | What comes before the damage, with a warning           |

A plain PDF is not opened.

## What it does not draw yet

- Overprint of pictures, gradient meshes and see-through objects
- Spot inks inside meshes and pictures: shown as their CMYK mix
- A pattern on the outline of letters: drawn as a flat colour
- A linked picture that is not in the file: shown as its small stored copy, or a crossed box

What a design loses is counted in `info.unsupported`, so you can tell the person looking at it.

## Browsers

Tested in Chrome 151 and Firefox 162. By the features it needs, it should work from Chrome and Edge 97, Firefox 114 and Safari 16.4. Safari has not been tested on a device. The heavy designs above took the browser 400 to 700 MB of memory in all; phones have not been tested.

It works without settings in Vite, webpack, Rollup, esbuild and Next.js. Importing it on a server is safe; open designs in the browser only.

## Contributing

```sh
pnpm install
pnpm dev      # test viewer at http://localhost:5180
pnpm check    # types, formatting, tests and build
pnpm kernel   # after a change to kernel/kernel.ts
```

A file that looks wrong is the most useful thing to report. Only attach designs you are allowed to share: a small file with the same fault is best. Fixes come with a test.

## Licence

[MIT](LICENSE). Not affiliated with Adobe. Illustrator and PostScript are trademarks of Adobe.

Files without a press profile are shown with colour values sampled from "U.S. Web Coated (SWOP) v2". The profile itself is not included.
