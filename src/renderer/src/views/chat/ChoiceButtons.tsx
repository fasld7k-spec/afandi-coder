import { memo } from 'react';
import type { ChatChoice } from '@shared/chatChoices';

/**
 * The options under an agent's message (a choices block, a mail's options), as a
 * row of buttons that wraps; the recommended one filled. A tap is the caller's
 * (it sends the option as the owner's words). Once he wrote after the message
 * (`disabled`) every button is inactive, and the one he sent (`picked`) keeps a
 * ✓. Each button reads in its own direction (a Latin label in an Arabic chat).
 */
export const ChoiceButtons = memo(function ChoiceButtons({ choices, picked, disabled, onPick }: {
  choices: ChatChoice[];
  picked: number | null;
  disabled: boolean;
  onPick(i: number): void;
}) {
  if (!choices.length) return null;
  return (
    <div className="mc-wa-choices" role="group" data-done={disabled ? 'true' : undefined}>
      {choices.map((c, i) => (
        <button
          key={i}
          type="button"
          className="mc-wa-choice"
          dir="auto"
          data-recommended={c.recommended ? 'true' : undefined}
          data-picked={picked === i ? 'true' : undefined}
          aria-pressed={disabled ? picked === i : undefined}
          disabled={disabled}
          title={c.detail}
          onClick={() => onPick(i)}
        >
          <span className="mc-wa-choice-label">{picked === i && <span aria-hidden>✓ </span>}{c.label}</span>
          {c.detail && <span className="mc-wa-choice-detail">{c.detail}</span>}
        </button>
      ))}
    </div>
  );
});
