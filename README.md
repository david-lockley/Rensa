# Rensa

Rensa is a free browser extension for Chrome and Firefox that helps you spot AI-generated cover photos while browsing Vinted.

Choose **Hide listing** to hide suspected AI photos and their listings, or **Mark cover** to keep browsing with a small “Possible AI” label. Hidden cards leave a gap so other items stay in place as you scroll. You can turn Rensa off or adjust the detection threshold at any time.

The detector can miss AI photos and flag genuine ones. A label is a prediction about the cover photo, not a judgment about the seller or the item.

## How it works

The release checks visible covers on your device with a bundled DINOv2 model and a classifier trained on reviewed listing photos. It uses WebGPU when available and falls back to WebAssembly. The model weights are included. Training photos and review records are excluded.

[Privacy policy](PRIVACY.md) · [Model credits and third-party notices](public/model-credits.txt)

## Build the extension

Use [Node.js 22.18.0](https://nodejs.org/en/blog/release/v22.18.0) with npm 10.9.3. The reference build runs on macOS with Apple silicon. The build downloads npm dependencies and uses the model files in this repository. No API key or training data is needed.

```sh
npm ci
npm run zip
npm run zip:firefox
npm run check
npm run test:production
```

- **Chrome** — Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose `.output/chrome-mv3`.
- **Firefox** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `.output/firefox-mv2/manifest.json`.

Refresh any open Vinted tabs after installation. To reproduce only the Firefox build from a clean checkout, run `npm run review:firefox`. This installs locked dependencies, verifies the model files, prepares the bundled runtime and builds the extension in `.output/firefox-mv2`.

## License and contributions

You can download Rensa, build it locally, fork the source and send pull requests. Please leave out private data, API keys and listing photos when contributing.

Rensa's original code, documentation and model contributions are licensed under the [Apache License 2.0](LICENSE). You can redistribute the code with or without changes under that license.

The logo, extension icons and promotional artwork are licensed separately. If you publish your own extension, choose a distinct name and artwork. See the [name and artwork policy](TRADEMARKS.md).

Third-party components retain their [original licenses](public/model-credits.txt).

## Development builds

Development and research modes include optional review tools that can save images locally or send a selected image to OpenAI using a developer-supplied key. These tools are excluded from the store builds. Use the production commands above for ordinary browsing.

Rensa is an independent project with no affiliation with Vinted.
