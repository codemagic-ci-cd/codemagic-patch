import { useUpdateDeployment } from "../../api/hooks/deployments";
import { HttpProblemError } from "../../api/problem";
import { useToast } from "../../components/overlay/ToastProvider";
import { TOGGLE, TOGGLE_INPUT, TOGGLE_TRACK } from "../../components/ui/form";
import type { Deployment } from "../../model/deployment";

/** The deployment's `protected` switch (`app.manage`); `cmpatch deployment setting --protected` sets the same field. */
export function ProtectedSetting({
  canManage,
  deployment,
  manageTip,
}: {
  canManage: boolean;
  deployment: Deployment;
  manageTip: string | undefined;
}) {
  const update = useUpdateDeployment();
  const toast = useToast();

  const onChange = (next: boolean) => {
    update.mutate(
      { deploymentId: deployment.id, body: { protected: next } },
      {
        onError: (err) => {
          toast.error("Could not change protection", {
            description:
              err instanceof HttpProblemError ? (err.detail ?? err.message) : undefined,
          });
        },
      },
    );
  };

  return (
    <span
      className="tip"
      data-tip={
        manageTip ?? "When on, only team admins and owners can rename or delete this deployment."
      }
    >
      <label className={`${TOGGLE} text-[13px]`}>
        <input
          type="checkbox"
          className={TOGGLE_INPUT}
          checked={deployment.protected}
          disabled={!canManage || update.isPending}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className={TOGGLE_TRACK} />
        Protected
      </label>
    </span>
  );
}
