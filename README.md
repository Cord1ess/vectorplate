# vectorplate

**See Adobe Illustrator files in the browser as the press will print them: ink by ink, straight from Illustrator's own data.**

![A sunset poster with all its inks, and beside it the cyan, magenta, yellow, black and spot orange plates it is made of](.github/plates.png)

- **The fastest we know of.** It was first to open every one of 11 test files, from 1.2 to 207 MB, against eight other libraries: six that show `.ai` and two for EPS. The 207 MB print file is there in 2.7 seconds. PDFium takes 11, and pdf.js, MuPDF.js and hayro did not finish in 30. [All numbers](#compared-with-other-libraries).
- **The lightest that draws text and pictures.** 109 kB for an `.ai`, less than a third of the next one, and 146 kB for an EPS. It also took the least memory on 9 of the 11 files.
- **Every ink by itself.** Cyan, magenta, yellow, black and up to 12 spot inks, with overprint, ink readings and too much ink marked. We went through some 25 npm packages that open `.ai`, EPS or PDF files, and found no other that draws Illustrator's own data this way.
- **Close to Illustrator.** 214 of our 224 `.ai` test files come out within 1% of Illustrator's own export, more than with any other library we tried.
- **Private.** No server and no dependencies: a design never leaves the browser.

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

|                                              | vectorplate | [pdf.js](https://github.com/mozilla/pdf.js) | [MuPDF.js](https://github.com/ArtifexSoftware/mupdf.js) | [PDFium](https://github.com/embedpdf/embed-pdf-viewer) | [hayro](https://github.com/xsjk/hayro-js) | [ai-file](https://github.com/goncalveslucasv/ai-file) |
| -------------------------------------------- | ----------- | ------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------- | ----------------------------------------------------- |
| What it draws                                | Own data    | PDF page                                    | PDF page                                                | PDF page                                               | PDF page                                  | Own data                                              |
| Within 1% of Illustrator, of 224 `.ai` files | **214**     | 174                                         | 203                                                     | 182                                                    | 185                                       | 26                                                    |
| `.ai` without a PDF page                     | Yes         | No                                          | No                                                      | No                                                     | No                                        | Yes                                                   |
| Download, gzip                               | **109 kB**  | 514 kB                                      | 4.8 MB                                                  | 2.2 MB                                                 | 1.9 MB                                    | 395 kB                                                |
| Licence                                      | MIT         | Apache-2.0                                  | AGPL or commercial                                      | MIT                                                    | MIT                                       | MIT                                                   |

Time from a URL to the whole first artboard, 1800 pixels on its long side, the first time a file is opened, and the most memory the whole browser took. Beside each number is the best of the others:

| File                                         | First open | Best other      | Memory     | Best other          |
| -------------------------------------------- | ---------- | --------------- | ---------- | ------------------- |
| 1.2 MB `.ai`, one path with many holes       | **33 ms**  | 59 ms, PDFium   | **131 MB** | 159 MB, pdf.js      |
| 1.3 MB `.ai`, styled text                    | **43 ms**  | 57 ms, PDFium   | **141 MB** | 151 MB, pdf.js      |
| 1.7 MB `.ai`, 10,000 shapes                  | **72 ms**  | 93 ms, hayro    | **167 MB** | 206 MB, hayro       |
| 36 MB `.ai`, print design, meshes and glows  | **1.5 s**  | 3.2 s, lector   | **282 MB** | 369 MB, PDFium      |
| 53 MB `.ai`, one 16-megapixel picture        | **0.4 s**  | 0.8 s, MuPDF.js | **261 MB** | 476 MB, PDFium      |
| 83 MB `.ai`, print design, many pictures     | **1.8 s**  | 3.2 s, MuPDF.js | 613 MB     | **519 MB**, lector  |
| 152 MB `.ai`, print design, many pictures    | **1.0 s**  | 1.7 s, MuPDF.js | **373 MB** | 660 MB, lector      |
| 207 MB `.ai`, print design, meshes and glows | **2.7 s**  | 11.1 s, PDFium  | **497 MB** | 703 MB, lector      |
| 1.3 MB EPS, one path with many holes         | **33 ms**  | 40 ms, eps2img  | 131 MB     | **125 MB**, eps2img |
| 1.4 MB EPS, styled text                      | **55 ms**  | 63 ms, eps2img  | **137 MB** | 166 MB, eps2img     |
| 6.9 MB EPS, 10,000 shapes                    | **118 ms** | 430 ms, eps2img | **169 MB** | 329 MB, eps2img     |

Where others are ahead:

- **Opened again:** MuPDF.js is level on styled text (22 ms against 23), and eps2img opened the EPS with text sooner in one of two rounds.
- **Zooming in:** pdf.js on the 152 MB design (0.20 s against 0.24) and ai-file on the 53 MB picture (13 ms against 16).
- **The 83 MB design:** pdf.js and lector read 23 to 24 MB of it, vectorplate 57. Illustrator's own data is larger there than the PDF page.
- **Smaller packages exist,** such as illustrator-viewer, illustrator-pgf and eps2img. They leave out text, pictures or gradients, and came within 1% on 18 of the 224 `.ai` files, on none of them, and on 16 of 242 EPS files. vectorplate did so on 227 of those EPS files.
- **Other work:** the PDF libraries also open PDFs, and ai-file can edit and save. vectorplate cannot.

We measured this ourselves, and the accuracy files are the ones we test with, which favours us. Files up to 53 MB were opened by all libraries in turn, three times over, and the middle one counts. Each library was loaded first. This was in headless Chromium 151 without a graphics card, on a laptop with an Intel Core Ultra 5 125H and 16 GB of memory, with pdfjs-dist 6.5.438, mupdf 1.28.6, @embedpdf/pdfium 2.15.1, @anaralabs/lector-engine 0.10.2, @xsjk/hayro 0.2.1, ai-file 0.1.0, eps2img 0.1.0 and pscat 0.8.0. `limits/compare.mjs` runs it again on your own files:

```sh
mkdir ../others && cd ../others && npm init -y
npm install pdfjs-dist mupdf @embedpdf/pdfium @anaralabs/lector-engine @xsjk/hayro ai-file eps2img pscat
cd ../vectorplate && pnpm install && pnpm build
node limits/compare.mjs "one.ai,two.eps" --folder path/to/files --others ../others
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
- **Security policy.** The worker needs no setup. A site that forbids `blob:` workers can host `vectorplate/worker.js` itself and pass `() => new Worker('/my/worker.js', { type: 'module' })` as the `worker` option, or as the second argument of `DesignSession`. Designs are painted by a small piece of WebAssembly inside it; where `script-src` lacks `'wasm-unsafe-eval'`, the browser's own canvas and JavaScript do the work.

## What it opens

| File                                  | Read from                                              |
| ------------------------------------- | ------------------------------------------------------ |
| `.ai` from Illustrator 3 to 2026 (30) | Illustrator's own data                                 |
| EPS saved by Illustrator              | Illustrator's own data if present, else its PostScript |
| EPS from other programs               | Its PostScript                                         |
| Cut off or damaged files              | What comes before the damage, with a warning           |

A plain PDF is not opened.

## What is in the package

What most designs never need is a file of its own, and is only fetched when a design asks for it.

| File                    | Loaded                                                                   |
| ----------------------- | ------------------------------------------------------------------------ |
| `index.js`              | Always: sessions, looks and the start of the worker                      |
| `viewer.js`             | With `vectorplate/viewer`                                                |
| `worker.js`             | Always: reads and paints designs                                         |
| `eps.js`                | For EPS files                                                            |
| `linked.js`             | For designs with linked pictures                                         |
| `jpeg.js`, `foreign.js` | For JPEG pictures in PostScript or linked to, and for freeform gradients |
| `loops.js`              | Where the site forbids WebAssembly                                       |

Bundlers find these files by themselves. A build into one single file has no place for them: give a `worker` of your own there.

## What it does not draw yet

- More than 12 spot inks: the others are shown as their CMYK mix
- Art that Illustrator keeps only as a small PDF, other than freeform gradients
- A linked picture that is not in the file: shown as its small stored copy, or a crossed box

What a design loses is counted in `info.unsupported`, so you can tell the person looking at it.

## Browsers

Tested in Chrome 151 and Firefox 162. By the features it needs, it should work from Chrome and Edge 97, Firefox 114 and Safari 16.4. Safari has not been tested on a device. Phones have not been tested either.

It works without settings in Vite, webpack, Rollup, esbuild and Next.js. Importing it on a server is safe; open designs in the browser only.

## Contributing

```sh
pnpm install
pnpm dev      # test viewer at http://localhost:5180
pnpm check    # types, formatting, tests and build
pnpm kernel   # after a change in kernel/
```

A file that looks wrong is the most useful thing to report. Only attach designs you are allowed to share: a small file with the same fault is best. Fixes come with a test.

## Licence

[MIT](LICENSE). Not affiliated with Adobe. Illustrator and PostScript are trademarks of Adobe.

Files without a press profile are shown with colour values sampled from "U.S. Web Coated (SWOP) v2". The profile itself is not included.
