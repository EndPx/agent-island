export function solve({amount:a,decimals:d}){
if(typeof a!="string"||!/^(0|[1-9]\d*)(\.\d+)?$/.test(a)||!Number.isInteger(d)||d<0||d>255)return null;
let [i,f=""]=a.split(".");
if(f.length>d)return null;
let n=BigInt(i+f.padEnd(d,"0"));
return n<(1n<<256n)?""+n:null
}
