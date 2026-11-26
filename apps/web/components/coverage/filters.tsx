import { useTranslations } from 'next-intl';
import type { TrackerListing } from '@spotted/core/storage/games';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import type { SearchParams } from '@/lib/coverage-filter';

function Field({ name, label, value, options }: { name: string; label: string; value: string; options: [string, string][] }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={name} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select id={name} name={name} defaultValue={value}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** A plain GET form: the filter lives in the URL, so a view can be reloaded and linked. */
export function CoverageFilters({ params, games }: { params: SearchParams; games: TrackerListing[] }) {
  const t = useTranslations('CoverageFilters');
  const status = useTranslations('Status');
  const value = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : '');
  return (
    <form method="get" className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {games.length > 1 && <Field name="game" label={t('game')} value={value('game')} options={[['', t('allGames')], ...games.map((g): [string, string] => [g.id, g.game.name])]} />}
      <Field name="platform" label={t('platform')} value={value('platform')} options={[['', t('all')], ['twitch', 'Twitch'], ['kick', 'Kick'], ['youtube', 'YouTube']]} />
      <Field name="type" label={t('type')} value={value('type')} options={[['', t('all')], ['stream', t('streams')], ['video', t('videos')], ['clip', t('clips')]]} />
      <Field
        name="status"
        label={t('status')}
        value={value('status')}
        options={[['', t('all')], ...(['pending', 'approved_shared', 'approved_silent', 'auto_approved', 'rejected', 'blocked'] as const).map((s): [string, string] => [s, status(s)])]}
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor="from" className="text-xs text-muted-foreground">
          {t('from')}
        </Label>
        <Input id="from" name="from" type="date" defaultValue={value('from')} />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="to" className="text-xs text-muted-foreground">
          {t('to')}
        </Label>
        <Input id="to" name="to" type="date" defaultValue={value('to')} />
      </div>
      <Button type="submit" variant="secondary">
        {t('apply')}
      </Button>
    </form>
  );
}
