import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import { Tooltip } from './Tooltip';

/**
 * Button that shows only an icon. `label` is required: it is the accessible
 * name and the tooltip text (icon-only controls must always be explained).
 */
export function IconButton({
  icon,
  label,
  active,
  small = false,
  variant = 'ghost',
  className = '',
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & {
  icon: IconName;
  label: string;
  /** Toggle state (aria-pressed) for on/off buttons such as mute or visibility. */
  active?: boolean;
  small?: boolean;
  variant?: 'ghost' | 'default' | 'primary' | 'danger';
}) {
  const cls = ['ui-iconbtn', `ui-iconbtn--${variant}`, small && 'ui-iconbtn--small', active && 'is-active', className].filter(Boolean).join(' ');
  return (
    <Tooltip text={label}>
      <button type="button" className={cls} aria-label={label} aria-pressed={active} {...rest}>
        <Icon name={icon} size={small ? 14 : 16} />
      </button>
    </Tooltip>
  );
}
