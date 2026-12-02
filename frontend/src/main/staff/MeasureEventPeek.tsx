/**
 * One measure event inside a modal (MeasureEventModal) - the detail of
 * /staff/measure-events/ with its styles: the charts, scores and the rating
 * form. Loaded only when an event is opened (the detail brings the charts).
 */
import MeasureEventDetail from './MeasureEventDetail';
import './StaffInsights.css';
import './MeasureEventsView.css';

const MeasureEventPeek = ({ id }: { id: number }) => (
  <div className="staff-insights me-page">
    {/* A saved rating stays on the event - the modal shows just this one. */}
    <MeasureEventDetail key={id} id={id} onReviewed={() => {}} />
  </div>
);

export default MeasureEventPeek;
