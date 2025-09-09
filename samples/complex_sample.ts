// Diverse constructs for extraction coverage

function topLevel(a: number) {
    function nestedA(x: string) {
        function deepA() {
            console.log('deepA');
        }

        deepA();
    }

    const arrowInside = (p: number) => {
        function innerArrowFn() {
            console.log('innerArrowFn');
        }

        const innerMost = () => {
            function superDeep() {
                console.log('superDeep');
            }

            superDeep();
        };
        innerArrowFn();
        innerMost();
        return p * 2;
    };
    const funcExprInside = function namedExpr(q: string) {
        function innerFuncExpr() {
        }

        return q + '!';
    };
    arrowInside(1);
    funcExprInside('hi');
    nestedA('x');
}

const arrowVar = (n: number) => {
    function localArrowChild() {
    }

    return n + 1;
};
const funcExprVar = function (m: number) {
    function innerM() {
    }

    return m - 1;
};

const obj = {
    methodA(v: number) {
        function insideMethodA() {
        }

        return v;
    },
    propArrow: (z: number) => {
        function propArrowChild() {
        }

        return z * z;
    },
    propFunc: function (w: number) {
        function propFuncChild() {
        }

        return w / 2;
    },
    nestedObj: {
        deepMethod() {
            function deepInner() {
            }
        }
    }
};

[1, 2, 3].map(v => {
    function mapCallbackInner() {
    }

    return v * 2;
});

(function () {
    function iifeInner() {
    }
})();

class MyClass {
    methodOne() {
        function innerClass() {
        }
    }

    async methodTwo() {
        const helper = async () => {
            function nestedAsyncHelper() {
            }
        };
        await helper();
    }
}

let later;
later = () => {
    function inLater() {
    }
};
let reassign;
reassign = function () {
    function inReassign() {
    }
};

const assignedLater: any = (function () {
    return (x: number) => {
        function insideReturnedArrow() {
        }

        return x;
    };
})();
assignedLater(5);

