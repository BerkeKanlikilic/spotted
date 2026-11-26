'use client';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Input } from './input';

/** A list of short phrases: Enter or comma adds, × removes. */
export function TagInput({ value, onChange, placeholder, id }: { value: string[]; onChange: (next: string[]) => void; placeholder?: string; id?: string }) {
  const t = useTranslations('TagInput');
  const [draft, setDraft] = useState('');
  const add = () => {
    const text = draft.trim();
    if (text && !value.some((v) => v.toLowerCase() === text.toLowerCase())) onChange([...value, text]);
    setDraft('');
  };
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <li key={v} className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
              {v}
              <button type="button" aria-label={t('remove', { item: v })} className="text-muted-foreground hover:text-foreground" onClick={() => onChange(value.filter((x) => x !== v))}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Input
        id={id}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
        }}
      />
    </div>
  );
}
