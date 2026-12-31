import { Toaster } from 'sonner';
import { ConfirmDialogHost } from './confirm-dialog';

export default function FeedbackHost({ dark }: { dark: boolean }) {
  return (
    <>
      <ConfirmDialogHost />
      <Toaster
        theme={dark ? 'dark' : 'light'}
        position="bottom-right"
        richColors
        closeButton
        visibleToasts={4}
        duration={3600}
        gap={10}
        offset={{ bottom: 20, right: 20 }}
        mobileOffset={{ bottom: 16, left: 16, right: 16 }}
        style={{ zIndex: 999999 }}
        toastOptions={{
          className: 'im-sonner-toast',
          descriptionClassName: 'im-sonner-desc',
        }}
      />
    </>
  );
}
