# Rensa privacy policy

This policy covers the Rensa browser extension distributed for Chrome and Firefox.

## What Rensa processes

Rensa reads listing identifiers and cover image addresses on supported Vinted pages. It requests visible cover images directly from Vinted’s image servers over HTTPS and checks them on your device to decide which listings to mark or hide. As with other image requests, Vinted’s servers receive the image request and your IP address.

The detector runs locally. Rensa does not send cover images, browsing activity or classification results to the developer, external AI services or analytics providers. Rensa does not sell personal data or use it for advertising.

## What stays in your browser

Rensa saves your preferences and caches recent classification results in local extension storage. Cache entries can include a listing ID, image URL, score and timestamp. This lets Rensa reuse results as you browse. The cache holds up to 600 entries. Results older than seven days are ignored when the cache loads.

## Your controls

Switch off **Turn on Rensa** in the popup to stop new checks. Turning Rensa off keeps your saved preferences and cache. Removing the extension clears its local storage.

Rensa uses access to Vinted pages and image servers for cover checks, local storage for settings and results, and Chrome’s offscreen permission to run the detector in the background.

For privacy questions, [open an issue](https://github.com/david-lockley/Rensa/issues). Issues are public, so please leave out personal information and private listing details.
