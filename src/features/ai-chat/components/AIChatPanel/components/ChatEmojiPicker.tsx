import { X } from 'lucide-react';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { cn } from '@/shared/utils/cn';

/* ── Emoji data (Telegram-style categories) ───────────────── */
const EMOJI_CATEGORIES = [
  { labelKey: 'aiChat.ui.frequent', icon: '🕐', emojis: ['👍', '❤️', '😂', '🔥', '👀', '✅', '🎉', '💯', '🤔', '😊', '👋', '🙏', '💪', '⭐', '🚀', '💡', '👏', '🤝', '💫', '✨'] },
  { labelKey: 'aiChat.ui.faces', icon: '😀', emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '😚', '😙', '🥲', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢', '🤮', '🥴', '😵', '🤯', '🤠', '🥳', '🥸', '😎', '🤓', '🧐', '😤', '😡', '🤬', '😈', '👿', '💀', '☠️', '💩', '🤡', '👹', '👺', '👻', '👽', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'] },
  { labelKey: 'aiChat.ui.gestures', icon: '👋', emojis: ['👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '🖕', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✍️', '💅', '🤳', '💪', '🦾', '🦿', '🦵', '🦶', '👂', '🦻', '👃', '👶', '👧', '🧑', '👱'] },
  { labelKey: 'aiChat.ui.animals', icon: '🐶', emojis: ['🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🙈', '🙉', '🙊', '🐔', '🐧', '🐦', '🐤', '🦆', '🦅', '🦉', '🦇', '🐺', '🐗', '🐴', '🦄', '🐝', '🪱', '🐛', '🦋', '🐌', '🐞', '🐜', '🪰', '🪲', '🪳', '🦟', '🦗', '🕷️', '🐢', '🐍', '🦎', '🦂', '🐠', '🐟', '🐡', '🐬', '🐳', '🐋', '🦈', '🐙', '🐚'] },
  { labelKey: 'aiChat.ui.food', icon: '🍔', emojis: ['🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️', '🫑', '🌽', '🥕', '🧄', '🧅', '🥔', '🍠', '🥐', '🍞', '🥖', '🥨', '🧀', '🥚', '🍳', '🧈', '🥞', '🧇', '🥩', '🍗', '🍖', '🌭', '🍔', '🍟', '🍕', '🫔', '🌮', '🌯', '🫕', '🥗', '🍝', '🍜', '🍲', '🍛', '🍣', '🍱', '🍙', '🍘'] },
  { labelKey: 'aiChat.ui.symbols', icon: '❤️', emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '⭐', '🌟', '✨', '💫', '🔥', '💥', '💢', '💦', '💨', '🕳️', '💣', '💬', '👁️‍🗨️', '🗨️', '🗯️', '💭', '❗', '❓', '❕', '❔', '‼️', '⁉️', '💤', '🎵', '🎶', '🔔', '📢', '📣', '💹', '🏷️'] },
  { labelKey: 'aiChat.ui.travel', icon: '✈️', emojis: ['🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚', '🚛', '🚜', '🛵', '🏍️', '🚲', '🛴', '🛹', '🚁', '✈️', '🛩️', '🚀', '🛸', '🚢', '⛵', '🚤', '🛥️', '⛴️', '🏠', '🏡', '🏢', '🏣', '🏥', '🏦', '🏨', '🏩', '🏪', '🏫', '🏬', '🏭', '🏯', '🏰', '💒', '🗼', '🗽', '⛪', '🕌', '🛕', '🕍', '🗾', '🎑', '🏞️', '🌅', '🌄', '🌠', '🎇', '🎆', '🌇', '🌆'] },
  { labelKey: 'aiChat.ui.objects', icon: '💻', emojis: ['⌚', '📱', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '🖲️', '🕹️', '🗜️', '💽', '💾', '💿', '📀', '📷', '📸', '📹', '🎥', '📽️', '🎞️', '📞', '☎️', '📟', '📠', '📺', '📻', '🎙️', '🎚️', '🎛️', '🧭', '⏱️', '⏲️', '⏰', '🕰️', '⌛', '📡', '🔋', '🔌', '💡', '🔦', '🕯️', '🪔', '🧯', '🛢️', '💸', '💵', '💴', '💶', '💷', '🪙', '💰', '💳', '🔑', '🗝️', '🔒', '🔓', '🔏', '🔐'] },
];

interface ChatEmojiPickerProps {
  emojiCategory: number;
  onCategoryChange: (category: number) => void;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function ChatEmojiPicker({ emojiCategory, onCategoryChange, onSelect, onClose }: ChatEmojiPickerProps) {
  const { t } = useLanguage();
  return (
    <div className="mx-1.5 mt-1 rounded-lg border border-[var(--border-secondary)] bg-[var(--bg-secondary)] overflow-hidden animate-in slide-in-from-top-1 duration-150">
      <div className="flex items-center border-b border-[var(--border-secondary)] bg-[var(--bg-tertiary)] overflow-x-auto scrollbar-none">
        {EMOJI_CATEGORIES.map((cat, idx) => (
          <button key={cat.labelKey} type="button" onClick={() => onCategoryChange(idx)}
            className={cn('flex items-center gap-1 px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors border-b-2 flex-shrink-0',
              emojiCategory === idx
                ? 'text-[var(--color-primary-500)] border-[var(--color-primary-500)]'
                : 'text-[var(--text-tertiary)] border-transparent hover:text-[var(--text-primary)]')}>
            <span className="text-sm">{cat.icon}</span>
            <span className="text-[11px]">{t(cat.labelKey)}</span>
          </button>
        ))}
        <div className="flex-1" />
        <button type="button" onClick={() => onClose()} aria-label={t('aiChat.ui.close')}
          className="p-1.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors flex-shrink-0">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="h-[144px] overflow-y-auto p-2">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(32px,1fr))] gap-0.5">
          {EMOJI_CATEGORIES[emojiCategory].emojis.map((emoji, i) => (
            <button key={`${emoji}-${i}`} type="button" onClick={() => onSelect(emoji)}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-[var(--bg-tertiary)] transition-colors text-lg">
              {emoji}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
