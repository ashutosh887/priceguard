/**
 * `/try`: put a failure shape in, watch the watchers disagree about it.
 *
 * The rest of the site reports what the detector decided. This is the one page where a reader
 * decides what to feed it. Every shape from the catalogue is staged during the build and scored
 * by the watchers that apply to it, and every panel is the real `Verdict` the watcher produced:
 * its own reasons, its own evidence keys, in its own order.
 *
 * It runs on `:target`, so it is a list of links and a stack of panels and there is still no
 * JavaScript on the page. That buys something a click handler would not: every shape has its own
 * URL, so a judge can be sent straight to the one that matters, and the back button works.
 */

import { Alert, AlertDescription, AlertTitle, Badge, cn } from '../ui/index.js';
import { Band, Disclosure, PageHead, renderPage } from '../shell.js';
import type { Scenario } from '../scenarios.js';

/** Evidence rows a card prints before the remainder folds into its disclosure. */
const INLINE_EVIDENCE = 5;

/**
 * Keys whose value differs anywhere across a watcher's panels are the only keys that could have
 * driven any call it made. A key that reads the same on every shape cannot decide anything, so
 * it folds; the moving few lead the card in the watcher's own order.
 */
function decidingKeysByWatcher(scenarios: readonly Scenario[]): Map<string, ReadonlySet<string>> {
  const seen = new Map<string, Map<string, string>>();
  const deciding = new Map<string, Set<string>>();
  for (const scenario of scenarios) {
    for (const verdict of scenario.verdicts) {
      const known = seen.get(verdict.watcher) ?? new Map<string, string>();
      const moving = deciding.get(verdict.watcher) ?? new Set<string>();
      for (const [key, value] of verdict.evidence) {
        const previous = known.get(key);
        if (previous === undefined) known.set(key, value);
        else if (previous !== value) moving.add(key);
      }
      seen.set(verdict.watcher, known);
      deciding.set(verdict.watcher, moving);
    }
  }
  return deciding;
}

export interface ScenarioGroup {
  scenarios: readonly Scenario[];
  command: string;
  source: string;
}

export interface ScenariosPageInput {
  scenarios: readonly Scenario[];
  command: string;
  source: string;
  synthetic: boolean;
  expiry: ScenarioGroup;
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

  const expiryBreaks = input.expiry.scenarios.filter((scenario) => scenario.breaking);
  const total = input.scenarios.length + input.expiry.scenarios.length;
  const deciding = decidingKeysByWatcher([...input.scenarios, ...input.expiry.scenarios]);
  const checks = [
    ...new Set(
      [...input.scenarios, ...input.expiry.scenarios].flatMap((scenario) =>
        scenario.verdicts.map((verdict) => verdict.watcher),
      ),
    ),
  ];

  return renderPage(
    {
      title: 'Try a break',
      description: `Stage any of the ${total} failure shapes against a committed capture and read what each check said about it, with the evidence it used.`,
      current: 'try',
    },
    <>
      <PageHead
        kicker={`${total} shapes · ${checks.length} checks · zero credits`}
        title="Break it yourself"
      >
        <p>Pick a way a scraper can fail, and read what each check said.</p>
      </PageHead>

      {input.synthetic ? (
        <Alert variant="loud" className="mb-5">
          <AlertTitle>Synthetic captures. The failure shapes are real; the boards are not.</AlertTitle>
          <AlertDescription>
            <p>
              The capture behind every panel was generated by seeded code. The price shapes stage
              against whichever committed store has the most history, and move to real captures on
              the third real night. The expiry shapes stage on the synthetic job board, because no
              real capture carries a validity date yet.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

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
        <Explorer
          scenarios={input.scenarios}
          command={input.command}
          deciding={deciding}
          intro={`Select any shape to see its ${input.scenarios[0]?.verdicts.length ?? 4} verdicts below.`}
        />
      </Band>

      <Band
        sourceKind="Staged on"
        source={input.expiry.source}
        title="The check that needs no history"
        lede={`A schema that declares a validity date makes one more failure readable from a single capture. ${
          expiryBreaks.length
        } of these ${input.expiry.scenarios.length} shapes must fire; all five checks read every one.`}
      >
        <Explorer scenarios={input.expiry.scenarios} command={input.expiry.command} deciding={deciding} />
      </Band>
    </>,
  );
}

/** One tab row and its stack of panels. */
function Explorer({
  scenarios,
  command,
  deciding,
  intro,
}: {
  scenarios: readonly Scenario[];
  command: string;
  deciding: ReadonlyMap<string, ReadonlySet<string>>;
  intro?: string;
}) {
  return (
    <div className="scn-scope">
      <style dangerouslySetInnerHTML={{ __html: tabStateStyles(scenarios) }} />
      {intro ? (
        <p className="text-muted-foreground mb-3 text-[0.8125rem]">{intro}</p>
      ) : null}
      <nav className="scn-tabs flex flex-wrap gap-1.5" aria-label="Failure shapes">
        {scenarios.map((scenario) => (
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
        {scenarios.map((scenario) => (
          <Panel key={scenario.id} scenario={scenario} command={command} deciding={deciding} />
        ))}
      </div>
    </div>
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
 * One shape, and what the watchers said.
 *
 * `must fire` / `must stay quiet` is the catalogue's own label, and the verdict beside each
 * watcher is compared against it rather than against a guess, so a watcher that is wrong here is
 * visibly wrong rather than merely coloured.
 */
function Panel({
  scenario,
  command,
  deciding,
}: {
  scenario: Scenario;
  command: string;
  deciding: ReadonlyMap<string, ReadonlySet<string>>;
}) {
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
          const moving = deciding.get(verdict.watcher);
          const lead =
            moving === undefined
              ? verdict.evidence.slice(0, INLINE_EVIDENCE)
              : verdict.evidence.filter(([key]) => moving.has(key)).slice(0, INLINE_EVIDENCE);
          const rest = verdict.evidence.filter(([key]) => !lead.some(([led]) => led === key));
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
                {lead.map(([key, value]) => (
                  <div key={key} className="col-span-2 flex gap-3">
                    <dt className="text-muted-foreground min-w-[10rem] flex-none">{key}</dt>
                    <dd className="min-w-0 break-words">{value}</dd>
                  </div>
                ))}
              </dl>

              {rest.length === 0 ? null : (
                <Disclosure
                  summary={`${rest.length} more evidence keys`}
                  label={`The ${rest.length} evidence keys that read the same on every shape`}
                >
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[0.6875rem]">
                    {rest.map(([key, value]) => (
                      <div key={key} className="col-span-2 flex gap-3">
                        <dt className="text-muted-foreground min-w-[10rem] flex-none">{key}</dt>
                        <dd className="min-w-0 break-words">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </Disclosure>
              )}
            </div>
          );
        })}
      </div>

      <code className="text-muted-foreground mt-5 block font-mono text-[0.6875rem]">
        {command.replace('<id>', scenario.id)}
      </code>
    </section>
  );
}
