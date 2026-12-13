import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { isComposingKey } from '@shared/imeGuard';
import { attachWants } from '@shared/attachDialog';
import { attachmentsFromPaste } from '@/components/pasteAttachments';

/** A file or folder for the next message: it travels as a PATH the agent reads. */
interface Attachment { path: string; name: string }

/** The box grows with its text up to this many pixels, then scrolls. */
const MAX_BOX_PX = 140;

/**
 * The conversation's composer: a textarea (Enter sends, Shift+Enter a new
 * line, never while an IME is choosing), the attach button and Send. A send
 * goes through the agent's queue as a person's message, exactly as the
 * workspace composer sends it (MessageQueueComposer): attachments ride in the
 * text as an "Attached files:" list of paths. Its bubble comes from the chat
 * log (enqueueMessage notes it), so nothing is drawn here. A group's composer
 * passes `onSend` instead: the text (attachments in it) is the group's to
 * send; false keeps it in the box.
 */
export function ChatComposer({ agentId, onSend, onSent }: {
  agentId?: string; onSend?: (body: string) => boolean | Promise<boolean>; onSent: () => void;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const enqueueMessage = useStore((s) => s.enqueueMessage);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  // Grow with the text. The box is border-box and scrollHeight leaves its
  // borders out: without them one line overflows and shows a scrollbar.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borders, MAX_BOX_PX)}px`;
  }, [text]);

  // A group's send is awaited: the box is read-only and takes no new files until it is done, so what empties
  // after it is exactly what was sent (nothing typed meanwhile is lost).
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const add = (incoming: Attachment[]) => {
    if (sendingRef.current) return;
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      const fresh = incoming.filter((a) => a.path && !seen.has(a.path));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
  };

  const pick = async () => {
    const res = await window.cth.attachFiles(attachWants(window.cth.platform)[0]);
    if (res.ok) add(res.files);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    add(files.map((f) => ({ path: window.cth.pathForFile(f), name: f.name })).filter((a) => a.path));
  };
  const onPaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const atts = await attachmentsFromPaste(e);
    if (atts.length) add(atts);
  };

  const canSend = (!!text.trim() || attachments.length > 0) && !sending;
  const send = async () => {
    if (!canSend || sendingRef.current) return;
    const body = attachments.length
      ? (text.trim() ? `${text}\n\nAttached files:\n` : 'Attached files:\n') + attachments.map((a) => `- ${a.path} (${a.name})`).join('\n')
      : text;
    if (onSend) {
      sendingRef.current = true;
      setSending(true);
      try {
        if (!(await onSend(body))) return;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    } else if (agentId) {
      enqueueMessage(agentId, body, { person: true });
    } else {
      return;
    }
    setText('');
    setAttachments([]);
    onSent();
    boxRef.current?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="mc-wa-composer" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {attachments.length > 0 && (
        <ul className="mc-wa-attachments" role="list">
          {attachments.map((a) => (
            <li key={a.path} title={a.path}>
              <span dir={rtl ? 'auto' : undefined}>{a.name}</span>
              <button type="button" disabled={sending} aria-label={t('queueComposer.removeAttachment')} onClick={() => setAttachments((p) => p.filter((x) => x.path !== a.path))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div className="mc-wa-composer-row">
        <button type="button" className="mc-wa-attach" disabled={sending} onClick={() => { void pick(); }} aria-label={t('chat.view.attach')} title={t('chat.view.attach')}>
          <svg viewBox="0 0 16 16" width={18} height={18} aria-hidden focusable="false">
            <path d="M10.5 4.5l-5 5a1.6 1.6 0 0 0 2.3 2.3l5.4-5.4a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l4-4" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" />
          </svg>
        </button>
        <textarea
          ref={boxRef}
          className="mc-wa-box"
          rows={1}
          dir={rtl ? 'auto' : undefined}
          value={text}
          readOnly={sending}
          aria-busy={sending || undefined}
          placeholder={t('chat.view.placeholder')}
          aria-label={t('chat.view.placeholder')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => { void onPaste(e); }}
        />
        <button type="button" className="mc-wa-send" onClick={() => { void send(); }} disabled={!canSend}>
          {t('chat.view.send')}
        </button>
      </div>
    </div>
  );
}
