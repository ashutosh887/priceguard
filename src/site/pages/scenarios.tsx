/**
 * `/try`: put a failure shape in, watch four watchers disagree about it.
 *
 * The rest of the site reports what the detector decided. This is the one page where a reader
 * decides what to feed it. Seventeen shapes from the catalogue, each staged against a committed
 * live capture during the build, each scored by all four watchers, and every panel is the real
 * `Verdict` the watcher produced: its own reasons, its own evidence keys, in its own order.
 *
 * It runs on `:target`, so it is a list of links and a stack of panels and there is still no
 * JavaScript on the page. That buys something a click handler would not: every shape has its own
 * URL, so a judge can be sent straight to the one that matters, and the back button works.
 */

import { Alert, AlertDescription, AlertTitle, Badge, cn } from '../ui/index.js';
import { Band, PageHead, renderPage } from '../shell.js';
import type { Scenario } from '../scenarios.js';

export interface ScenariosPageInput {
  scenarios: readonly Scenario[];
  /** The command that reproduces any one panel, for the gutter. */
  command: string;
  /** Where the capture behind every panel came from. */
  source: string;
  /**
   * True while the captures behind the panels are generated rather than scraped.
   *
   * The live store holds one capture per collector and a baseline needs three, so every null-rate
   * rule is correctly silent against it. A page about what the watchers do needs history for them
   * to read, so it stages against whichever committed store has the most, and says which.
   */
  synthetic: boolean;
}

/** A URL fragment per shape, so a panel can be linked to directly. */
function anchor(id: string): string {
  return `try-${id}`;
}

/**
 * Marks the one tab whose shape is on stage, and recedes the rest.
 *
 * CSS cannot walk from a `:target` back up to the link that points at it, so the matching rule
 * per shape is generated here from the same ids the tab row prints. It is constant for a given
 * build, ships as plain CSS, and keeps every tab's state expressible without a script.
 */
function tabStateStyles(scenarios: readonly Scenario[]): string {
  const pressed =
    'opacity:1;color:hsl(var(--background));background:hsl(var(--foreground));box-shadow:none';
  const perShape = scenarios
    .map((scenario) => {
      const id = anchor(scenario.id);
      return `.scn-scope:has(#${id}:target) .scn-tab[href="#${id}"]{${pressed}}`;
    })
    .join('');
  return [
    /* The sticky bar would otherwise cover the heading the fragment scrolled to. */
    '.scn-panel:target{scroll-margin-top:4.5rem}',
    /* With a panel staged, the other tabs step back; pointing or focusing restores one. */
    '.scn-scope:has(.scn-panel:target) .scn-tab{opacity:.55}',
    `.scn-scope:has(.scn-panel:target) .scn-tab:hover,.scn-scope:has(.scn-panel:target) .scn-tab:focus-visible{opacity:1}`,
    /* Nothing staged yet, first load: the tab for the panel showing by default is pressed. */
    `.scn-scope:not(:has(.scn-panel:target)) .scn-tab:first-child{${pressed}}`,
    /* The same half-pixel press every other control on the site answers with. */
    '.scn-scope .scn-tab:active{transform:translateY(0.5px)}',
    perShape,
    /* Joined by newlines: a stray semicolon between rules makes Chrome drop the next one. */
  ].join('\n');
}

export function renderScenarios(input: ScenariosPageInput): string {
  const breaks = input.scenarios.filter((scenario) => scenario.breaking);
  const ordinary = input.scenarios.filter((scenario) => !scenario.breaking);
  const missed = breaks.filter((scenario) => !scenario.caught);
  const criedWolf = ordinary.filter((scenario) => scenario.caught);

  return renderPage(
    {
      title: 'Try a break',
      description:
        'Stage any of the seventeen failure shapes against a real committed capture and read what all four watchers said about it, with the evidence each one used.',
      current: 'try',
    },
    <>
      <PageHead
        kicker={`${input.scenarios.length} shapes · 4 watchers · zero credits`}
        title="Break it yourself"
      >
        <p>Pick a way a scraper can fail, and read what each of the four checks said.</p>
      </PageHead>

      <Band
        title="What a correct detector has to do"
        lede={`${breaks.length} of these shapes must fire and ${ordinary.length} must not.`}
      >
        <div className="grid gap-x-10 gap-y-6 sm:grid-cols-3">
          <Figure
            value={`${breaks.length - missed.length} of ${breaks.length}`}
            label="breaks some watcher caught"
            verdict="good"
          />
          <Figure
            value={`${missed.length} of ${breaks.length}`}
            label={
              missed.length === 0
                ? 'breaks nothing here catches'
                : `caught by nothing: ${missed.map((scenario) => scenario.id).join(', ')}`
            }
            verdict={missed.length === 0 ? 'quiet' : 'bad'}
          />
          <Figure
            value={`${criedWolf.length} of ${ordinary.length}`}
            label="ordinary days wrongly fired on"
            verdict={criedWolf.length === 0 ? 'quiet' : 'bad'}
          />
        </div>
      </Band>

      <Band
        sourceKind="Staged on"
        source={input.source}
        title="Pick a shape"
        lede="Every panel is a real evaluation, run during the build."
      >
        {input.synthetic ? (
          <Alert variant="loud" className="mb-6">
            <AlertTitle>Synthetic captures. The failure shapes are real; the board is not.</AlertTitle>
            <AlertDescription>
              <p>
                The capture behind every panel was generated by seeded code. A baseline needs
                three captures and the live store holds one, so this page switches to real captures
                on the third real night.
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="scn-scope">
          <style dangerouslySetInnerHTML={{ __html: tabStateStyles(input.scenarios) }} />
          <p className="text-muted-foreground mb-3 text-[0.8125rem]">
            Click any shape to see its four verdicts below.
          </p>
          <nav className="scn-tabs flex flex-wrap gap-1.5" aria-label="Failure shapes">
            {input.scenarios.map((scenario) => (
              <a
                key={scenario.id}
                href={`#${anchor(scenario.id)}`}
                className={cn(
                  'scn-tab rounded-full px-3 py-1 font-mono text-[0.71875rem]',
                  scenario.breaking ? 'scn-tab-break' : 'scn-tab-ordinary',
                )}
              >
                {scenario.id}
              </a>
            ))}
          </nav>

          <div className="scn mt-7">
            {input.scenarios.map((scenario) => (
              <Panel key={scenario.id} scenario={scenario} command={input.command} />
            ))}
          </div>
        </div>
      </Band>
    </>,
  );
}

function Figure({
  value,
  label,
  verdict,
}: {
  value: string;
  label: string;
  verdict: 'good' | 'bad' | 'quiet';
}) {
  return (
    <div>
      <p
        className={cn(
          'tnum text-[1.75rem] leading-none font-semibold tracking-[-0.03em]',
          verdict === 'good' ? 'text-ok-ink' : verdict === 'bad' ? 'text-danger-ink' : '',
        )}
      >
        {value}
      </p>
      <p className="text-muted-foreground mt-2 max-w-[30ch] text-[0.8125rem]">{label}</p>
    </div>
  );
}

/**
 * One shape, and what the four watchers said.
 *
 * `must fire` / `must stay quiet` is the catalogue's own label, and the verdict beside each
 * watcher is compared against it rather than against a guess, so a watcher that is wrong here is
 * visibly wrong rather than merely coloured.
 */
function Panel({ scenario, command }: { scenario: Scenario; command: string }) {
  const expectation = scenario.breaking ? 'must fire' : 'must stay quiet';
  return (
    <section id={anchor(scenario.id)} className="scn-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h3 className="font-mono text-[1.0625rem] font-semibold tracking-[-0.02em]">
          {scenario.id}
        </h3>
        <span className="flex flex-none flex-wrap items-baseline gap-2">
          <Badge variant={scenario.breaking ? 'broken' : 'default'}>{expectation}</Badge>
          {scenario.needsPrior ? <Badge>needs last night's capture</Badge> : null}
        </span>
      </div>
      <p className="text-muted-foreground mt-2 max-w-[74ch] text-[0.9375rem]">
        {scenario.description}
      </p>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {scenario.verdicts.map((verdict) => {
          const rightCall = verdict.fired === scenario.breaking;
          return (
            <div key={verdict.watcher} className="bg-muted/40 rounded-xl px-4 py-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <code className="text-[0.8125rem] font-semibold">{verdict.watcher}</code>
                <span className="flex flex-none items-baseline gap-2">
                  <span
                    className={cn(
                      'text-[0.8125rem] font-semibold',
                      verdict.fired ? 'text-danger-ink' : 'text-muted-foreground',
                    )}
                  >
                    {verdict.fired ? 'FIRED' : 'quiet'}
                  </span>
                  <span
                    className={cn(
                      'text-[0.6875rem]',
                      rightCall ? 'text-ok-ink' : 'text-danger-ink font-medium',
                    )}
                  >
                    {rightCall ? 'correct' : scenario.breaking ? 'missed it' : 'false alarm'}
                  </span>
                </span>
              </div>

              {verdict.reasons.length === 0 ? null : (
                <ul className="mt-3 space-y-1">
                  {verdict.reasons.map((reason) => (
                    <li key={reason} className="text-[0.8125rem]">
                      {reason}
                    </li>
                  ))}
                </ul>
              )}

              <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[0.6875rem]">
                {verdict.evidence.map(([key, value]) => (
                  <div key={key} className="col-span-2 flex gap-3">
                    <dt className="text-muted-foreground/75 min-w-[10rem] flex-none">{key}</dt>
                    <dd className="min-w-0 break-words">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          );
        })}
      </div>

      <code className="text-muted-foreground/80 mt-5 block font-mono text-[0.6875rem]">
        {command.replace('<id>', scenario.id)}
      </code>
    </section>
  );
}
