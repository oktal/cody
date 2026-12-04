import { fn, workflow } from "cody-flow";

const greet = fn("greet", (name: string) => `Hello, ${name}`);
const sign = fn("sign", (text: string) => `${text}!`);
const audit = fn("audit", (_name: string) => null);

export default workflow("greeting", (name: string) => {
  const greeting = sign(greet(name));
  audit(name);
  return greeting;
});
