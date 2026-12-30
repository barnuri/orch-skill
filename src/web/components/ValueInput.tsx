import { useId } from "react";
import type { InputHTMLAttributes } from "react";

interface ValueInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label?: string;
  value: string | number;
  onChange: (value: string) => void;
}

/** Report the input string unchanged so a cleared field stays empty, not zero. */
function ValueInput({ type, label, id, onChange, ...rest }: ValueInputProps & { type: "number" | "date" | "range" }) {
  const auto = useId();
  const inputId = id ?? auto;
  const input = <input {...rest} id={inputId} type={type} onChange={(event) => onChange(event.target.value)} />;
  if (label === undefined) return input;
  return (
    <>
      {input}
      <label htmlFor={inputId}>{label}</label>
    </>
  );
}

export function NumberInput(props: ValueInputProps) {
  return <ValueInput {...props} type="number" />;
}

export function DateInput(props: ValueInputProps) {
  return <ValueInput {...props} type="date" />;
}

export function RangeInput(props: ValueInputProps) {
  return <ValueInput {...props} type="range" />;
}
