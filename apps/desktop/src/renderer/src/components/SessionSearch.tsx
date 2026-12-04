import { Search } from "lucide-react";
import { memo } from "react";

interface SessionSearchProps {
  value: string;
  label: string;
  onChange: (value: string) => void;
}

export const SessionSearch = memo(function SessionSearch({
  value,
  label,
  onChange,
}: SessionSearchProps) {
  return (
    <label className="session-search">
      <Search aria-hidden="true" size={14} />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
      />
    </label>
  );
});
