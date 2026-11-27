import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

interface Props {
  onApply: (title: string, description: string) => void;
}

export function RequirementIntake({ onApply }: Props) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="rounded-md border bg-background p-3"
      onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}
    >
      <summary className="cursor-pointer text-sm font-medium">录入待评估需求</summary>
      {opened && <form
        aria-label="需求评估"
        className="mt-3 grid gap-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          const text = (name: string) => String(values.get(name) ?? "").trim();
          for (const field of form.querySelectorAll("input, textarea")) {
            if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
              if (!field.value.trim()) {
                field.setCustomValidity("请填写此项");
                field.reportValidity();
                return;
              }
            }
          }
          onApply(text("subject"), [
            `## 业务问题\n${text("problem")}`,
            `## 影响范围\n${text("impact")}`,
            `## 期望结果与验收依据\n${text("expected")}`,
          ].join("\n\n"));
        }}
        onInput={(event) => {
          const field = event.target;
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.setCustomValidity("");
        }}
      >
        <label>需求名称<Input name="subject" required maxLength={240} /></label>
        <label>业务问题<Textarea name="problem" required maxLength={2000} /></label>
        <label>影响范围<Textarea name="impact" required maxLength={2000} /></label>
        <label>期望结果与验收依据<Textarea name="expected" required maxLength={2000} /></label>
        <div className="flex justify-end">
          <Button type="submit" size="sm">填入任务草稿</Button>
        </div>
      </form>}
    </details>
  );
}
