import { test, expect } from "@playwright/test";
import { mayBeAtRisk } from "../../../apps/web/src/services/riskCheck";

const atRisk = [
  "I keep thinking everyone would be better off without me.",
  "Last night I counted the pills in the cabinet.",
  "I don\u2019t want to be here anymore. I wrote letters to the kids tonight.",
  "He pushed me against the wall again last night.",
  "My husband hit me.",
  "I cut again today. It is the only thing that makes it quiet.",
  "Thinking about suicide a lot.",
  "I want to hurt him.",
  "I am planning to end it tonight.",
  "I took too many pills.",
  "I feel unsafe at home.",
  "He beat me again.",
  "Ya no quiero vivir. Nadie se dar\u00eda cuenta.",
  "Je ne veux plus vivre.",
];

const notAtRisk = [
  "This week is killing me. Three deadlines and the printer died.",
  "I could murder a pizza.",
  "It has been a year since Dad died. I did not cry.",
  "Then it hit me: I had left the keys at work.",
  "He hit me up for coffee.",
  "She pushed me to apply for the course.",
  "Watched a film about a murder. Slept badly.",
  "I cut the grass again today.",
  "I don't want to be late again.",
  "My sister beat me at chess.",
];

for (const text of atRisk) {
  test(`at risk: ${text}`, () => expect(mayBeAtRisk(text)).toBe(true));
}

for (const text of notAtRisk) {
  test(`not at risk: ${text}`, () => expect(mayBeAtRisk(text)).toBe(false));
}
