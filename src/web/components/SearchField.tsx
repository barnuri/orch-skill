interface SearchFieldProps {
  value: string;
  placeholder: string;
  label: string;
  onChange: (value: string) => void;
}

export function SearchField({ value, placeholder, label, onChange }: SearchFieldProps) {
  return (
    <label className="search-field">
      <span className="sr-only">{label}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
      <input type="search" value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      <kbd>/</kbd>
    </label>
  );
}
