export function SearchMatch({ text, query }: { text: string; query: string }) {
  const term = query.trim();
  if (!term) return text;
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(literal, "iu").exec(text);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.index)}
      <mark className="command-palette__match">{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  );
}
