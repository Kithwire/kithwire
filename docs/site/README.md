# Kithwire documentation site

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm docs:build`. Then open `docs/site/dist/index.html` in a browser. Navigation, search, and themes work offline. Press `Ctrl+K` or `Cmd+K` to search. Source links point to the repository.

The build reads the Markdown guides and the OpenAPI document of the gateway. To change a page, edit its source file and run the build again. To publish a new guide, add a navigation entry in `pages.mjs`. In the guides, keep relative Markdown links and GitHub-style heading anchors. The build fails on a broken link between published pages or their headings, and CI runs the same build.

The generated `dist` directory contains only static files, so you can serve it from a domain or a subdirectory. It needs no environment variables, backend, credentials, or analytics. Keep the font licenses next to the fonts.

On your machine, `pnpm docs:build` writes only to `docs/site/dist`. Pushes to `master` deploy automatically to `https://kithwire.github.io/kithwire/` through `.github/workflows/pages.yml`.
