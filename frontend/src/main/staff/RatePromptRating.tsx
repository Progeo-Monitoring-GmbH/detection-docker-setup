/**
 * The rating of one event inside the prompt after the login (RatePromptModal) - the
 * detail of /staff/measure-events/ with its styles. Loaded only when a staff member
 * starts rating (the detail brings the charts along).
 */
import MeasureEventDetail from './MeasureEventDetail';
import './StaffInsights.css';
import './MeasureEventsView.css';

type RatePromptRatingProps = {
  /** The event's index id. */
  id: number;
  /** Every sensor of the event is rated by me now. */
  onDone: () => void;
  /** "Next event" (button, key N): skip this one. */
  onSkip: () => void;
};

const RatePromptRating = ({ id, onDone, onSkip }: RatePromptRatingProps) => (
  <div className="staff-insights me-page">
    <MeasureEventDetail
      key={id}
      id={id}
      onReviewed={(_row, done) => {
        if (done) {
          onDone();
        }
      }}
      onNext={() => onSkip()}
    />
  </div>
);

export default RatePromptRating;
