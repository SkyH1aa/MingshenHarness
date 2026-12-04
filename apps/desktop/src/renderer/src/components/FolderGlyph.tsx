/** React Bits Folder's hinged cover and paper fan, scaled for real tree rows. */
export function FolderGlyph({ open }: { open: boolean }) {
  return (
    <span className="folder-glyph" data-folder-glyph="" data-folder-open={open} aria-hidden="true">
      <i className="folder-glyph__back" />
      <i className="folder-glyph__paper folder-glyph__paper--1" />
      <i className="folder-glyph__paper folder-glyph__paper--2" />
      <i className="folder-glyph__front--left" />
    </span>
  );
}
