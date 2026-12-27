import { Component, type ReactNode, type RefObject } from 'react';

type Props = {
  root: RefObject<HTMLDivElement | null>;
  filter: string;
  loose: boolean;
  className: string;
  children: ReactNode;
};
type Place = { id: string; top: number } | null;

/** Holds the card at the top of a column still when tickets above it come or go, unless it is `loose`. */
export class KeepPlace extends Component<Props> {
  override getSnapshotBeforeUpdate(before: Props): Place {
    const scroller = this.props.root.current?.closest('.scroll');
    if (before.loose || this.props.loose) return null;
    if (!scroller || before.filter !== this.props.filter || scroller.scrollTop <= 0) return null;
    const edge = scroller.getBoundingClientRect().top;
    for (const card of this.props.root.current?.querySelectorAll<HTMLElement>('[data-ticket]') ?? []) {
      const { top, bottom } = card.getBoundingClientRect();
      if (bottom > edge) return { id: card.dataset.ticket ?? '', top };
    }
    return null;
  }

  override componentDidUpdate(before: Props, _state: unknown, place: Place) {
    const scroller = this.props.root.current?.closest('.scroll');
    if (scroller && before.filter !== this.props.filter) scroller.scrollTop = 0;
    if (!place || !scroller) return;
    const card = this.props.root.current?.querySelector(`[data-ticket="${place.id}"]`);
    if (card) scroller.scrollTop += card.getBoundingClientRect().top - place.top;
  }

  override render() {
    return (
      <div ref={this.props.root} className={this.props.className}>
        {this.props.children}
      </div>
    );
  }
}
