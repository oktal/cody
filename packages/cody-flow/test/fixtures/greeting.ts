import { task, workflow } from "cody-flow";

const greet = task("greet", (name: string) => `Hello, ${name}`);
const sign = task("sign", (text: string) => `${text}!`);
const audit = task("audit", (_name: string) => null);

export default workflow("greeting", (name: string) => {
  const greeting = sign(greet(name));
  audit(name);
  return greeting;
});
