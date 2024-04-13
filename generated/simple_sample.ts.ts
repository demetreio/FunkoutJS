function func1() {
  func2();
  func5();
}

function func5() {
  console.log("func5");
}

function func7() {
  console.log("func7");
}

function func6() {
  console.log("func6");
}

function func2() {
  console.log("func2");
  func3();
  func4();
}

function func4() {
  console.log("func4");
}

function func3() {
  console.log("func3");
}
