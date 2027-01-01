import { useQueryClient } from '@tanstack/react-query';
import { Modal } from '@/shared/components/ui';
import { SpaceConnectorsTab } from '@/features/connectors';
import { useLanguage } from '@/shared/i18n/LanguageContext';

interface MailConnectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId?: number;
}

export function MailConnectDialog({ open, onOpenChange, spaceId }: MailConnectDialogProps) {
  const queryClient = useQueryClient();
  const { t } = useLanguage();
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        onOpenChange(open);
        // A freshly-linked mailbox should surface in the account switcher, which
        // reads the compatible-accounts query — invalidate it as the modal closes.
        if (!open) {
          void queryClient.invalidateQueries({ queryKey: ['connectors', 'compatible'] });
        }
      }}
      title={t('mail.page.connectTitle')}
      description={t('mail.page.connectDescription')}
      size="lg"
    >
      {spaceId ? (
        <SpaceConnectorsTab spaceId={spaceId} initialExpandedSlug="imap" />
      ) : (
        <p className="text-sm text-[var(--text-tertiary)]">
          {t('mail.page.noSpace')}
        </p>
      )}
    </Modal>
  );
}
