import { useId } from "react";
import type { InputHTMLAttributes } from "react";

interface NumberInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
}

/** A number stepper built from the bank: a native `<input type="number">` kept in the DOM, with an optional label. */
export function NumberInput({ label, value, onChange, id, ...rest }: NumberInputProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const input = (
    <input
      {...rest}
      id={inputId}
      type="number"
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
