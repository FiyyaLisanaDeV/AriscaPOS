import { forwardRef, type InputHTMLAttributes } from 'react';
import { formatRpInput, parseRpInput } from '../utils/format';

interface CurrencyInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: number | string;
  onValueChange: (amount: number) => void;
  /** When true, value 0 renders as empty string with placeholder "Rp. 0" instead of "Rp. 0" */
  allowEmptyZero?: boolean;
  /** Selects full text on focus so typing immediately replaces default amount */
  selectOnFocus?: boolean;
}

export const CurrencyInput = forwardRef<HTMLInputElement, CurrencyInputProps>(
  function CurrencyInput(
    {
      value,
      onValueChange,
      allowEmptyZero = false,
      selectOnFocus = true,
      placeholder = 'Rp. 0',
      className = 'kasmini-input font-extrabold',
      autoFocus,
      onFocus,
      ...rest
    },
    ref,
  ) {
    const displayValue = formatRpInput(value, allowEmptyZero);

    return (
      <input
        {...rest}
        ref={ref}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        autoFocus={autoFocus}
        data-autofocus={autoFocus ? 'true' : undefined}
        data-select-on-focus={selectOnFocus ? 'true' : undefined}
        placeholder={placeholder}
        value={displayValue}
        onFocus={(e) => {
          if (selectOnFocus || parseRpInput(value) === 0) {
            requestAnimationFrame(() => e.target.select());
          }
          onFocus?.(e);
        }}
        onChange={(e) => {
          const raw = e.target.value;
          const cleanedDigits = raw.replace(/[^\d]/g, '');
          if (!cleanedDigits) {
            onValueChange(0);
            return;
          }
          onValueChange(parseRpInput(cleanedDigits));
        }}
        className={className}
      />
    );
  },
);
