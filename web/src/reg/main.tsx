// 扫码登记页的入口（/r）。同事用手机扫门口的二维码打开，不用登录；和工作台是分开打包的，手机上打开快。
import "../styles/tokens.css";
import "./scan.css";
import { render } from "preact";
import { Scan } from "./Scan";

render(<Scan />, document.getElementById("reg")!);
