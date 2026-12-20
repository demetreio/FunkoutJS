import type { JSX } from 'preact';
import React, { useState } from 'preact/compat';

export default function MathOperations() {
  const [first, setFirst] = useState(0);
  const [second, setSecond] = useState(0);
  const [result, setResult] = useState(0);

  // The two declarations can move. The returned callback needs setValue.
  function makeHandler(setValue: (value: number) => void) {
    function parseNumber(text: string) {
      const value = Number(text);
      return Number.isFinite(value) ? value : 0;
    }

    return (event: JSX.TargetedInputEvent<HTMLInputElement>) => {
      setValue(parseNumber(event.currentTarget.value));
    };
  }

  const add = () => setResult(first + second);
  const subtract = () => setResult(first - second);
  const multiply = () => setResult(first * second);
  const divide = () => {
    if (second === 0) {
      alert('Cannot divide by zero.');
      return;
    }
    setResult(first / second);
  };

  return (
    <div>
      <input
        aria-label="First number"
        type="number"
        value={first}
        onInput={makeHandler(setFirst)}
      />
      <input
        aria-label="Second number"
        type="number"
        value={second}
        onInput={makeHandler(setSecond)}
      />
      <button onClick={add}>Add</button>
      <button onClick={subtract}>Subtract</button>
      <button onClick={multiply}>Multiply</button>
      <button onClick={divide}>Divide</button>
      <h2>Result: {result}</h2>
    </div>
  );
}
