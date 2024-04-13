import React from 'preact/compat';
import { useState } from 'preact/compat'

export default function MathOperations() {
  // State hooks for the two numbers and the result
  const [number1, setNumber1] = useState(0);
  const [number2, setNumber2] = useState(0);
  const [result, setResult] = useState(0);

  // Function to handle the change on the first input
  const handleNumber1Change = (event: { target: { value: any; }; }) => {
    setNumber1(Number(event.target.value));
  };

  // Function to handle the change on the second input
  const handleNumber2Change = (event: { target: { value: any; }; }) => {
    setNumber2(Number(event.target.value));
    function handleNumber2ChangeSubFunction(){
      console.log('handleNumber2ChangeSubFunction');
      const some = function handleNumber2ChangeSubSubFunction(){
        console.log('handleNumber2ChangeSubSubFunction');
      }
    }
  };

  // Function to add the two numbers
  const add = () => {
    setResult(number1 + number2);
  };

  // Function to subtract the second number from the first
  const subtract = () => {
    setResult(number1 - number2);
  };

  // Function to multiply the two numbers
  const multiply = () => {
    setResult(number1 * number2);
  };

  // Function to divide the first number by the second
  // Checks for division by zero
  const divide = () => {
    if (number2 === 0) {
      alert('Cannot divide by zero.');
      return;
    }
    setResult(number1 / number2);
  };

  return (
    <div>
      <input type="number" value={number1} />
      <input type="number" value={number2} />
      <button onClick={add}>Add</button>
      <button onClick={subtract}>Subtract</button>
      <button onClick={multiply}>Multiply</button>
      <button onClick={divide}>Divide</button>
      <h2>Result: {result}</h2>
    </div>
  );
}