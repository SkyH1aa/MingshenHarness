# Legacy PPT preview fixtures

These are unchanged binary test files from Apache POI. They are data fixtures,
not executables, and must only be read by the local document parser. No Office
automation, macros, external links, embedded objects or network conversion are
run by the tests.

## Provenance

- Upstream repository: https://github.com/apache/poi
- Pinned commit: `2915fbea02307270f9137d678ffaa79343f97f18`
- `incorrect_slide_order.ppt` (9,728 bytes):
  https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/test-data/slideshow/incorrect_slide_order.ppt
  SHA-256: `c9fcede64db56c68d7a2c34667800ee96eae6e4f36a07290c4b47793c7a8bb40`
- `empty.ppt` (10,240 bytes):
  https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/test-data/slideshow/empty.ppt
  SHA-256: `cc2bd402a951c443d6296b855c49ad79710da2c6ffb16db3ebde55351621ae6a`

The upstream order regression test specifies three pages titled `Slide 1`,
`Slide 2`, `Slide 3`, despite the records' physical order differing from the
presentation order:
https://github.com/apache/poi/blob/2915fbea02307270f9137d678ffaa79343f97f18/poi-scratchpad/src/test/java/org/apache/poi/hslf/usermodel/TestSlideOrdering.java

`empty.ppt` has no presentation slides. It is not evidence for a presentation
containing a blank slide; that separate case needs a dedicated parser test.

## License And Attribution

Apache POI is distributed under Apache License 2.0. Its upstream license and
notice are included unmodified as `LICENSE` and `NOTICE` alongside these files.

- License source:
  https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/legal/LICENSE
- Notice source:
  https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/legal/NOTICE
- Applicable upstream attribution: Apache POI, Copyright 2003-2026 The Apache
  Software Foundation. See `NOTICE` for the complete original notice.

## Preview Scope

The fixture assertions establish local extraction of live presentation slide
order, page count and slide text. They do not establish original slide layout,
pagination geometry, font styling, images, charts, animations, speaker notes or
embedded object rendering. Historical or malformed record streams must not be
scanned as a fallback.
