export default defineBackground(() => {
  browser.alarms.onAlarm.addListener((alarm) => {
    console.log("tick", alarm.name);
  });
});
