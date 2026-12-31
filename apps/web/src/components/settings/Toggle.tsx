import { useState } from "react";
import { clsx } from "clsx";
import { Switch } from "@headlessui/react";

export function Toggle(props) {
  const { name, description, disabled, onToggle } = props;
  const [enabled, setEnabled] = useState(props.enabled);

  const toggle = (newValue) => {
    setEnabled(newValue);
    onToggle(newValue).catch(() => setEnabled(!newValue));
  };

  return (
    <Switch.Group as="div" className="flex items-center justify-between gap-6">
      <span className="flex flex-col">
        <Switch.Label
          as="span"
          className="text-[15px] font-semibold leading-6"
          passive
        >
          {name}
        </Switch.Label>
        <Switch.Description as="span" className="text-sm text-ink-muted">
          {description}
        </Switch.Description>
      </span>
      <Switch
        checked={enabled}
        disabled={disabled}
        onChange={(newValue) => toggle(newValue)}
        className="flex h-11 w-[52px] flex-none items-center rounded-md disabled:cursor-default disabled:opacity-50"
      >
        <span
          aria-hidden="true"
          className={clsx(
            "h-7 w-[52px] rounded-full p-[3px] transition-colors duration-200",
            enabled ? "bg-pen" : "bg-ink-muted",
          )}
        >
          <span
            className={clsx(
              "block h-[22px] w-[22px] rounded-full bg-paper transition-transform duration-200",
              enabled && "translate-x-6",
            )}
          />
        </span>
      </Switch>
    </Switch.Group>
  );
}
