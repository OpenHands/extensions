import { useState } from "react";
import { Card } from "./Card";
import { greeting } from "./greeting";

export function App() {
  const [count, setCount] = useState(0);
  const label: string = greeting("pill");
  return (
    <>
      <main id="top">
        <Card title={label} />
        <button className="counter" type="button" onClick={() => setCount(count + 1)}>
          Count is {count}
        </button>
      </main>
    </>
  );
}
