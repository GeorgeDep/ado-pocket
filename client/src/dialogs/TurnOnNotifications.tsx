import type { useNotifications } from '../notifications';
import { Sheet } from '../ui/Sheet';

type Props = { change: ReturnType<typeof useNotifications>['change']; onClose: () => void };

export function TurnOnNotifications({ change, onClose }: Props) {
  return (
    <Sheet
      title="Turn on notifications?"
      size="small"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            Not now
          </button>
          <button type="button" className="button primary" onClick={() => change(true).then(onClose)}>
            Turn on
          </button>
        </>
      }
    />
  );
}
