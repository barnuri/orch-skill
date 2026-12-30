import { useId } from "react";
import type { InputHTMLAttributes } from "react";

interface RangeInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
}

/** A range slider built from the bank: a native `<input type="range">` kept in the DOM, with an optional label. */
export function RangeInput({ label, value, onChange, id, ...rest }: RangeInputProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const input = (
    <input
      {...rest}
      id={inputId}
      type="range"
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  );
  if (label === undefined) {
    return input;
  }
  return (
    <>
      {input}
      <label htmlFor={inputId}>{label}</label>
    </>
  );
}
