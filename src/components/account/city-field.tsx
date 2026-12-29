'use client';

// A form's city field with the type-ahead (role replay 2026-11-25, P2-12): the label, the hint,
// the error and "My city is missing", around CityCombobox. The forms render it once hydrated and
// keep their select of the large cities before that (and without JavaScript), and load this module
// only then (LazyCityField in ./lazy-city-field), so it is not in a page's first JavaScript.

import type { ReactNode } from 'react';

import { fieldId, type FormState } from '@/lib/form-state';
import { type CityChoice, CityCombobox } from './city-combobox';
import { FieldError, FieldLabel, Hint, describedBy } from './fields';
import { MissingCityLink } from './missing-city-link';

export function CityField({
  form,
  name,
  label,
  state,
  hint,
  optional,
  value,
  onValue,
  countryCode,
  next,
  disabled,
  autoFocus,
}: {
  form: string;
  name: string;
  label: ReactNode;
  state: FormState;
  hint?: ReactNode;
  optional?: boolean;
  value: CityChoice | null;
  onValue: (choice: CityChoice | null) => void;
  /** Only this country's places, when the form has chosen one. */
  countryCode?: string | null;
  /** This form's address, for "My city is missing" to come back to. */
  next: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const id = fieldId(form, name);
  const error = state.status === 'error' ? state.fields?.[name] : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = `${id}-error`;
  return (
    <div data-field="" data-city-field="" className="grid grid-cols-[minmax(0,1fr)] content-start gap-1.5">
      <FieldLabel id={id} label={label} optional={optional} />
      <CityCombobox
        id={id}
        name={name}
        value={value}
        onValue={onValue}
        countryCode={countryCode}
        describedBy={describedBy(hintId, error && errorId)}
        errorId={errorId}
        invalid={Boolean(error)}
        disabled={disabled}
        autoFocus={autoFocus}
      />
      <Hint id={hintId} hint={hint} />
      <FieldError id={errorId} error={error} />
      {/* A grid, so the line is exactly the link's 44 px, as under the select (LazyCityField). */}
      <p className="grid justify-items-start">
        <MissingCityLink next={next} countryCode={countryCode} />
      </p>
    </div>
  );
}
