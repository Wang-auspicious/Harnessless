import {useState} from 'react';
import type {DesignRevision} from '../../../main/spec-workflow/software-design/reviews.ts';
import type {DesignHandoffReceipt} from '../../../main/spec-workflow/software-design/handoff.ts';
import {forgeApi} from '../api/client.ts';

export function DesignHandoffPanel({snapshot}: {snapshot: DesignRevision}) {
  const [receipt, setReceipt] = useState<DesignHandoffReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      setReceipt(
        await forgeApi.handoffDesign(snapshot.designId, snapshot.revision, {
          expectedHash: snapshot.contentSha256,
        }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <button
        className="btn btn-primary"
        disabled={busy}
        onClick={() => void submit()}
      >
        {busy ? '正在交接…' : '交接 PM / 查看签收结果'}
      </button>
      {error && <p role="alert">{error}</p>}
      {receipt && (
        <details open>
          <summary>PM 已签收 · {receipt.plan.tasks.length} 个任务</summary>
          <p>
            任务会话 {receipt.sessionId} · 计划 {receipt.plan.id}
          </p>
          <pre>{JSON.stringify(receipt.plan.tasks, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
