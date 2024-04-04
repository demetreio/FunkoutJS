// function func1(a1: unknown, b2: number){
//     console.log('func1');
//     function func1_1(a11: string, b21: object){
//         console.log('func1_1');
//         function func1_2(){
//             console.log('func1_2');
//         }
//         function func1_3(){
//             console.log('func1_3');
//         }
//         function func1_4(){
//             console.log('func1_4');
//         }
//         func1_2();
//         func1_3();
//         func1_4();
//     }
//     function func2_2(a: number, b: number){
//         console.log('func2_2');
//         function func2_2_1(){
//             console.log('func2_2_1');
//         }
//         function func2_3(){
//             console.log('func2_3');
//             function func2_2_1_1(){
//                 console.log('func2_2_1_1');
//             }
//             function func2_3_1(){
//                 console.log('func2_3_1');
//             }
//             func2_2_1_1();
//             func2_3_1();
//         }
//         function func2_4(){
//             console.log('func2_4');
//         }
//         func2_2_1();
//         func2_3();
//         func2_4();
//     }
//     func1_1('', {});
//     func2_2(1, 2);
// }