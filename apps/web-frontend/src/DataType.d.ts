declare type IcsGameKey =
  | 'genshin'
  | 'starrail'
  | 'zzz'
  | 'fgo'
  | 'ak'
  | 'mc'
  | 'pns'
  | 'ba'
  | 'ba-jp'
  | 'nikke'
  | 'cbjq'
  | 'endfield'
  | 'nte'
  | 'umamusume'
  | 'naruto'
  | 'yanyun';

declare type menuItem = {
  name: string;
  path: string;
  icon: string; // 对应列表要展示的icon的url
  element: JSX.Element;
  /** 对应 Worker 的 /ics/:game 订阅键；没有 iCal 订阅的游戏不填 */
  icalKey?: IcsGameKey;
};
