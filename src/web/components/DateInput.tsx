import { useId } from "react";
import type { InputHTMLAttributes } from "react";

interface DateInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
}

/** A date picker built from the bank: a native `<input type="date">` kept in the DOM, with an optional label. */
export function DateInput({ label, value, onChange, id, ...rest }: DateInputProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const input = (
    <input
      {...rest}
      id={inputId}
      type="date"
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
