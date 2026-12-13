import { useCallback } from 'react';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { DEFAULT_CHARACTER } from '@/scene/office/castRoster';
import { useStore } from '@/store/store';
import { SpritePortrait } from '@/components/SpritePortrait';

/** An agent id → its portrait's character; a member no longer on the team gets the default face. */
export function useCharacterOf(): (id: string) => OfficeCharacterName {
  const agents = useStore((s) => s.agents);
  return useCallback((id: string) => agents.find((a) => a.id === id)?.character ?? DEFAULT_CHARACTER, [agents]);
}

/** One small round face (a voter on a poll bar, a member chip). */
export function Face({ id, size }: { id: string; size: number }) {
  const characterOf = useCharacterOf();
  return (
    <span className="mc-wa-face" style={{ inlineSize: size, blockSize: size }} aria-hidden>
      <SpritePortrait character={characterOf(id)} size={size} />
    </span>
  );
}

/**
 * A meeting group's picture: up to three members' portraits stacked in one
 * round tile (meetingViewModel.groupAvatarIds picks them). One face fills the
 * tile; two sit side by side, overlapping; three make a small triangle.
 * Placed with logical insets, so the stack mirrors in Arabic.
 */
export function GroupAvatar({ ids, size = 40 }: { ids: readonly string[]; size?: number }) {
  const characterOf = useCharacterOf();
  const faces = ids.slice(0, 3);
  if (faces.length <= 1) {
    return (
      <span className="mc-wa-avatar" style={{ inlineSize: size, blockSize: size }} aria-hidden>
        {faces[0] && <SpritePortrait character={characterOf(faces[0])} size={size} />}
      </span>
    );
  }
  const face = Math.round(size * (faces.length === 2 ? 0.62 : 0.56));
  return (
    <span className="mc-wa-gavatar" data-count={faces.length} style={{ inlineSize: size, blockSize: size }} aria-hidden>
      {faces.map((id, i) => (
        <span key={id} className="mc-wa-gface" data-i={i} style={{ inlineSize: face, blockSize: face }}>
          <SpritePortrait character={characterOf(id)} size={face} />
        </span>
      ))}
    </span>
  );
}
