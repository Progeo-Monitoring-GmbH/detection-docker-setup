import { type ReactNode, useState } from 'react';
import { Card, Collapse } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import './NoiseProfile.css';
import type { NoiseProfile, NoiseRating } from './noiseProfiles';
import {
  NoiseProfileControls,
  NoiseProfileHeader,
  NoiseProfileRangeBar,
  NoiseRatingTiles,
  noiseViewLabel,
  type NoiseViewState,
  type ProfileRange,
} from './NoiseProfilePanelParts';

export type { NoiseViewState, ProfileRange } from './NoiseProfilePanelParts';

type NoiseProfilePanelProps = {
  /** The shown device's name - a profile belongs to one device. */
  deviceName: string | null;
  /** The profiles of the shown device, newest first. */
  profiles: NoiseProfile[];
  /** Per profile: its rating for the loaded period. */
  ratings: ReadonlyMap<number, NoiseRating | null>;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** The profile tried out ("Anwenden") - not active for anyone else. */
  testedId: number | null;
  onTest: (id: number | null) => void;
  view: NoiseViewState;
  busy: boolean;
  /** The selected span (2nd / 3rd plot with S, or under the frame slider). */
  range: ProfileRange | null;
  onClearRange: () => void;
  /** A quick span ("Letzte 7 Tage"): the last `days` days up to now. */
  onPickRange: (range: ProfileRange) => void;
  onCreate: () => void;
  onEdit: (profile: NoiseProfile) => void;
  onActivate: (profile: NoiseProfile) => void;
  onDeactivate: () => void;
  onDelete: (profile: NoiseProfile) => void;
  onDownload: (profile: NoiseProfile) => void;
  /** The draft being edited - its editor and rating replace the selection's. */
  draftName: string | null;
  draftRating: NoiseRating | null;
  editor: ReactNode;
  /** Below everything: the thresholds (ThresholdMixerToggle). */
  thresholds?: ReactNode;
};

/**
 * Minimized until opened - the measurements above come first. An edit
 * (a new or changed profile) opens it: the editor must be seen.
 */
const useOpenWhileEditing = (editing: boolean) => {
  const [open, setOpen] = useState(false);
  // Opened when editing starts - adjusted during render, not in an effect.
  const [wasEditing, setWasEditing] = useState(false);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) {
      setOpen(true);
    }
  }
  return { open, toggle: () => setOpen((shown) => !shown) };
};

/**
 * The rating shown: the draft's while editing, else the picked (or active)
 * profile's - without any of them there is nothing to rate, and no rating
 * is shown.
 */
const shownRating = ({
  editing,
  draftName,
  draftRating,
  rated,
  ratings,
}: {
  editing: boolean;
  draftName: string | null;
  draftRating: NoiseRating | null;
  rated: NoiseProfile | null;
  ratings: ReadonlyMap<number, NoiseRating | null>;
}) => {
  if (editing) {
    return { show: true, rating: draftRating, name: draftName };
  }
  if (rated) {
    return { show: true, rating: ratings.get(rated.id) ?? null, name: rated.name };
  }
  return { show: false, rating: null, name: null };
};

type BodyProps = {
  panel: NoiseProfilePanelProps;
  selected: NoiseProfile | null;
  active: NoiseProfile | null;
  /** Busy or editing. */
  locked: boolean;
  shown: ReturnType<typeof shownRating>;
  /** Asks before `profile` is deleted. */
  onDelete: (profile: NoiseProfile) => void;
};

/** The unfolded panel: the controls, the span, the rating, the thresholds and the editor. */
const NoiseProfilePanelBody = ({ panel, selected, active, locked, shown, onDelete }: BodyProps) => {
  const { t } = useTranslation();
  return (
    <Card.Body className="px-3 pt-1 pb-3 mx-3 d-flex flex-column gap-3">
      <NoiseProfileControls
        profiles={panel.profiles}
        ratings={panel.ratings}
        selected={selected}
        active={active}
        testedId={panel.testedId}
        locked={locked}
        onSelect={panel.onSelect}
        onTest={panel.onTest}
        onActivate={panel.onActivate}
        onDeactivate={panel.onDeactivate}
        onEdit={panel.onEdit}
        onDownload={panel.onDownload}
        onDelete={onDelete}
      />

      <NoiseProfileRangeBar
        range={panel.range}
        locked={locked}
        onClearRange={panel.onClearRange}
        onPickRange={panel.onPickRange}
        onCreate={panel.onCreate}
      />

      {shown.show && (
        <div data-testid="noise-profile-rating">
          <div className="small text-muted mb-2" data-testid="noise-profile-rating-of">
            {t('noise_profile_rating_of', { name: shown.name ?? '' })}
          </div>
          <NoiseRatingTiles rating={shown.rating} />
        </div>
      )}

      {/* The thresholds the rating counts against - right below it. */}
      {panel.thresholds ?? null}

      {panel.editor}
    </Card.Body>
  );
};

/** Deleting a profile waits for this confirmation. */
const DeleteProfileDialog = ({
  deleting,
  onDelete,
  onClose,
}: {
  deleting: NoiseProfile | null;
  onDelete: (profile: NoiseProfile) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={deleting !== null}
      title={t('noise_profile_delete_title')}
      message={t(deleting?.is_active ? 'noise_profile_delete_message_active' : 'noise_profile_delete_message', {
        name: deleting?.name ?? '',
      })}
      confirmLabel={t('noise_profile_delete')}
      cancelLabel={t('noise_profile_delete_cancel')}
      onConfirm={() => {
        if (deleting) {
          onDelete(deleting);
        }
        onClose();
      }}
      onCancel={onClose}
      testId="noise-profile-delete-dialog"
    />
  );
};

/**
 * Staff: the Störungsprofile of the shown device in their own, foldable
 * panel - pick one (rated for the loaded period), try it ("Anwenden"), switch
 * it active for everyone, edit it in its plot or make a new one from the
 * selected span; Bewertung, Passung and Wirkung big on top. The thresholds
 * the rating counts against can be loaded right here.
 */
const NoiseProfilePanel = (props: NoiseProfilePanelProps) => {
  const { t } = useTranslation();
  const { profiles, selectedId, testedId, draftName, busy } = props;
  const editing = draftName != null;
  const { open, toggle } = useOpenWhileEditing(editing);
  // The profile whose delete waits for the confirmation.
  const [deleting, setDeleting] = useState<NoiseProfile | null>(null);
  const selected = profiles.find((profile) => profile.id === selectedId) ?? null;
  const active = profiles.find((profile) => profile.is_active) ?? null;
  const tested = profiles.find((profile) => profile.id === testedId) ?? null;
  const shown = shownRating({
    editing,
    draftName,
    draftRating: props.draftRating,
    rated: selected ?? active,
    ratings: props.ratings,
  });

  return (
    <Card className="border-0 shadow-sm" data-testid="noise-profile-panel">
      <Card.Header className="bg-transparent border-0 px-3 pt-3 pb-2 d-flex flex-wrap align-items-center gap-2">
        <NoiseProfileHeader
          open={open}
          onToggle={toggle}
          deviceName={props.deviceName}
          rating={shown.rating}
          viewLabel={noiseViewLabel(props.view, active, tested, t)}
          busy={busy}
        />
      </Card.Header>
      <Collapse in={open}>
        <div id="analyse-noise-profile" data-testid="noise-profile-body">
          <NoiseProfilePanelBody
            panel={props}
            selected={selected}
            active={active}
            locked={busy || editing}
            shown={shown}
            onDelete={setDeleting}
          />
        </div>
      </Collapse>
      <DeleteProfileDialog deleting={deleting} onDelete={props.onDelete} onClose={() => setDeleting(null)} />
    </Card>
  );
};

export default NoiseProfilePanel;
