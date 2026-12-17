import { request } from "node:http";

/** Send the supplied request target without URL normalization. @param {{host:string,port:number,path:string,method?:string,headers?:import('node:http').OutgoingHttpHeaders}} options */
export function rawRequest(options) {
  return new Promise((resolve, reject) => {
    const req = request({ ...options, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end();
  });
}
