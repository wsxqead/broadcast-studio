import { useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

export type WelcomeChoice = 'wizard' | 'obs' | 'manual' | 'later';

/**
 * First-run welcome (Phase 14). Shown once to a new user (host onboarding =
 * "pending"). Existing users never see it. No choice starts a broadcast,
 * opens a device or changes an existing setting.
 */
export function WelcomeDialog({ onChoose }: { onChoose: (c: WelcomeChoice) => void }) {
  const t = useT();
  const options: { id: WelcomeChoice; primary?: boolean }[] = [{ id: 'wizard', primary: true }, { id: 'obs' }, { id: 'manual' }, { id: 'later' }];
  return (
    <Dialog
      title={t('p14.welcome.title')}
      className="welcome"
      actions={
        <Button onClick={() => onChoose('later')} data-testid="welcome-later">
          {t('p14.welcome.later')}
        </Button>
      }
    >
      <div data-testid="welcome">
        <p>{t('p14.welcome.intro')}</p>
        <div className="welcome__options">
          {options.slice(0, 3).map((o) => (
            <button key={o.id} type="button" className={`welcome__option${o.primary ? ' is-primary' : ''}`} data-testid={`welcome-${o.id}`} onClick={() => onChoose(o.id)}>
              <strong>{t(`p14.welcome.${o.id}` as 'p14.welcome.wizard')}</strong>
              <span className="small muted">{t(`p14.welcome.${o.id}.hint` as 'p14.welcome.wizard.hint')}</span>
            </button>
          ))}
        </div>
        <p className="small muted">{t('p14.welcome.note')}</p>
      </div>
    </Dialog>
  );
}
