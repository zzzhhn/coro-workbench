import StatusMark, { type StatusMarkStatus } from './StatusMark';

export function JobStateLine({ status, title, detail, percent }: {
  status: StatusMarkStatus; title: string; detail?: string; percent?: number;
}) {
  return <span className="job-state-line" data-state={status}>
    <span aria-hidden="true"><StatusMark status={status} progress={percent === undefined ? undefined : percent / 100}
      size={18} strike={false} color="var(--accent)" doneColor="var(--ink)" errorColor="var(--danger)" /></span>
    <strong>{title}</strong>{detail && <small>{detail}</small>}{percent !== undefined && <b>{percent}%</b>}
  </span>;
}
