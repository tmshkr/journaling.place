import { useState } from "react";
import { getAppearance, setAppearance } from "src/services/theme";
import type { Appearance as Choice } from "src/services/theme";

const choices: { value: Choice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function Appearance() {
  const [current, setCurrent] = useState(getAppearance);

  const choose = (choice: Choice) => {
    setAppearance(choice);
    setCurrent(choice);
  };

  return (
    <fieldset>
      <legend className="mb-3.5 font-print text-[28px] leading-8">
        Appearance
      </legend>
      <div className="flex flex-wrap gap-x-7">
        {choices.map(({ value, label }) => (
          <label
            key={value}
            className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[15px]"
          >
            <input
              type="radio"
              name="appearance"
              value={value}
              checked={current === value}
              onChange={() => choose(value)}
              className="h-[18px] w-[18px] accent-pen"
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
