#include <Arduino.h>
#include <WiFi.h>
#include <WiFiMulti.h>
#include <ESPmDNS.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <LiquidCrystal_I2C.h>
#include <MFRC522.h>
#include <SPI.h>
#include <Preferences.h>
#include <time.h>
#include "config.h"
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

LiquidCrystal_I2C lcd(0x27,16,2);
MFRC522 rfid(RFID_SS,RFID_RST);
Preferences prefs;
WiFiMulti wifiMulti;
bool mdnsStarted=false;
void ensureMdns(){
 if(!mdnsStarted && WiFi.status()==WL_CONNECTED){
  mdnsStarted=MDNS.begin(DEVICE_ID);
  Serial.printf("MDNS begin=%d\n",mdnsStarted?1:0);
 }
}
class MdnsTlsClient : public WiFiClientSecure {
 public:
  IPAddress cachedIp;
  uint32_t cachedAt=0;
  int connect(const char* host,uint16_t port,int32_t timeout) override {
   _timeout=timeout;
   return connect(host,port);
  }
  int connect(const char* host,uint16_t port) override {
   String h(host);
   if(h.endsWith(".local")){
    ensureMdns();
    uint32_t now=millis();
    if(cachedIp==IPAddress(0,0,0,0) || now-cachedAt>60000){
     String shortName=h.substring(0,h.length()-6);
     IPAddress ip=MDNS.queryHost(shortName,1500);
     if(ip!=IPAddress(0,0,0,0)){
      cachedIp=ip;cachedAt=now;
      Serial.printf("MDNS %s -> %s\n",host,cachedIp.toString().c_str());
     }else{
      Serial.printf("MDNS resolve failed: %s\n",host);
     }
    }
    if(cachedIp!=IPAddress(0,0,0,0)){
     int ok=WiFiClientSecure::connect(cachedIp,port,host,_CA_cert,_cert,_private_key);
     if(ok)return 1;
     cachedIp=IPAddress(0,0,0,0);
     return 0;
    }
    return 0;
   }
   return WiFiClientSecure::connect(host,port);
  }
};
portMUX_TYPE mux=portMUX_INITIALIZER_UNLOCKED;
volatile bool fireEdge=false;
bool fault=false,charging=false;
String faultCode;
uint32_t fullSince=0,shortSince=0;
uint32_t beepsAt=0,lastTouch=0,touchAt=0,clearAt=0,lastDisplay=0;
bool held=false,wasTouch=false;
int page=0;
String session,bootId;
uint32_t sequence=0,lastTelemetry=0;
time_t stopAt=0;
uint32_t cardWaitAt=0,cardWaitMs=0;
uint32_t elapsedMs=0;
uint32_t powerW=0,priceVnd=0,limitMs=0;
bool hasRate=false;
uint32_t lastContact=0,chargeSince=0,fullAt=0;
String lastResult;
QueueHandle_t outgoing,commands;

struct Message {char body[768]; bool scan=false; uint32_t created=0;};
uint32_t soundAt=0,lastScan=0,noticeAt=0,lastRgbAt=0;
String notice,waitText;
bool pillarDisabled=false;
bool pillarMaintenance=false;
String disabledLine1="Tru tam ngung",disabledLine2="Lien he quan ly";
String lastLcdNoticeId,serverLcdLine1,serverLcdLine2;
uint32_t serverLcdAt=0;
int earlyStage=0,earlyMinutes=0;
uint32_t earlyAt=0;
String earlyBooking,earlyStartTime,earlyEndTime;
const char* pattern="";
// Active buzzer: four bars of 3/4 at 144 BPM, one bit per sixteenth.
constexpr char fullRhythm[] =
 "1010" "1110" "1000"
 "1010" "1111" "1000"
 "1010" "1110" "1010"
 "1100" "1010" "1111";
constexpr uint32_t fullBeatMs=104;
static_assert((sizeof(fullRhythm)-1)*fullBeatMs==4992,"Full alert duration");
bool playingFull=false;
void sound(const char* pulses){
 if(fault)return;
 pattern=pulses;soundAt=millis();
}
void tickSound(uint32_t now){
 if(playingFull){
  size_t beat=(now-fullAt)/fullBeatMs;
  if(!fault&&!charging&&beat<sizeof(fullRhythm)-1){
   digitalWrite(BUZZER,fullRhythm[beat]=='1');
   return;
  }
  playingFull=false;
 }
 uint32_t elapsed=now-beepsAt;
 size_t step=(now-soundAt)/50;
 bool active=false;
 if(fault){
  if(beepsAt){
   if(faultCode=="SHORT_CIRCUIT_SIMULATED"){
    active=elapsed<2000 && (elapsed/250)%2==0;
   }else{
    active=elapsed<2500 && (elapsed/250)%2==0;
   }
  }
 }else{
  active=step<strlen(pattern)&&pattern[step]=='1';
 }
 digitalWrite(BUZZER,active);
}
void tickRgbLed(uint32_t now){
 if(now-lastRgbAt<40)return;
 lastRgbAt=now;
 if(fault){
  uint8_t v=((now/250)%2==0)?48:0;
  neopixelWrite(RGB_BUILTIN,v,0,0);
  return;
 }
 uint16_t h=(now/50)%360;
 uint8_t region=h/60;
 uint8_t rem=(h%60)*255/60;
 const uint8_t maxV=28;
 uint8_t inc=(uint16_t(rem)*maxV)/255;
 uint8_t dec=maxV-inc;
 uint8_t r=0,g=0,b=0;
 switch(region){
  case 0: r=maxV; g=inc;  b=0;    break;
  case 1: r=dec;  g=maxV; b=0;    break;
  case 2: r=0;    g=maxV; b=inc;  break;
  case 3: r=0;    g=dec;  b=maxV; break;
  case 4: r=inc;  g=0;    b=maxV; break;
  default:r=maxV; g=0;    b=dec;  break;
 }
 neopixelWrite(RGB_BUILTIN,r,g,b);
}
void feedback(const String& text){
 notice=text;noticeAt=millis();lastDisplay=noticeAt-1100;
}
void output(bool on);
void finishCharge(){
 output(false);
 if(charging){sound("11100111111");feedback("Da dung sac");}
 charging=false;
}
void output(bool on){
 if(on)elapsedMs=0;
 else if(charging)elapsedMs=millis()-chargeSince;
 digitalWrite(OUTPUT_PIN,(on==OUTPUT_ACTIVE_HIGH)?HIGH:LOW);}
void IRAM_ATTR fireISR(){portENTER_CRITICAL_ISR(&mux);fireEdge=true;portEXIT_CRITICAL_ISR(&mux);}
void enqueue(JsonDocument& doc){
 Message m{};m.scan=doc["type"]=="RFID_SCAN";m.created=millis();serializeJson(doc,m.body,sizeof(m.body));
 xQueueSend(outgoing,&m,0);
}
void event(const char* type,const String& value=""){
 JsonDocument d;d["elapsedMs"]=charging?millis()-chargeSince:elapsedMs;d["type"]=type;d["value"]=value;d["sessionId"]=session;
 d["sequence"]=++sequence;d["bootId"]=bootId;enqueue(d);
}
void trip(const char* code="FIRE_DETECTED"){
 output(false);
 if(fault && (faultCode=="FIRE_DETECTED" || String(code)==faultCode))return;
 fault=true;charging=false;beepsAt=millis();faultCode=code;
 prefs.putString("faultCode",faultCode);
 prefs.putBool("fault",true);
 prefs.putBool("firePending",faultCode=="FIRE_DETECTED");
 prefs.putBool("shortPending",faultCode=="SHORT_CIRCUIT_SIMULATED");
 event(code);
}
void network(void*){
 MdnsTlsClient tls;tls.setCACert(ROOT_CA);
 HTTPClient http;http.setTimeout(3000);http.setConnectTimeout(3000);
 http.setReuse(true);
 if(!http.begin(tls,String(ADAPTER_URL)+"/devices/"+DEVICE_ID+"/exchange")){vTaskDelete(nullptr);return;}
 Message pending{};bool hasPending=false;
 while(true){
  if(WiFi.status()!=WL_CONNECTED){
   mdnsStarted=false;tls.cachedIp=IPAddress(0,0,0,0);
   wifiMulti.run(3000);
   Serial.printf("WIFI status=%d\n",WiFi.status());
   if(WiFi.status()!=WL_CONNECTED){vTaskDelay(pdMS_TO_TICKS(2000));continue;}
  }
  ensureMdns();
  if(!hasPending)hasPending=xQueueReceive(outgoing,&pending,pdMS_TO_TICKS(1200))==pdTRUE;
  if(hasPending&&pending.scan&&millis()-pending.created>4000){
   hasPending=false;
   Message failed{};strcpy(failed.body,"{\"scanResult\":\"ERROR\"}");
   xQueueSend(commands,&failed,portMAX_DELAY);continue;
  }
  http.addHeader("Authorization",String("Bearer ")+DEVICE_TOKEN);
  http.addHeader("Content-Type","application/json");
  String payload=hasPending?String(pending.body):"{\"type\":\"POLL\"}";
  int status=http.POST(payload);
  Serial.printf("EXCHANGE wifi=%d http=%d\n",WiFi.status(),status);
  if(status==200){
   String body=http.getString();
   if(body.length()<sizeof(Message::body)){
    Message reply{};body.toCharArray(reply.body,sizeof(reply.body));
    // Main loop alone owns hardware state.
    xQueueSend(commands,&reply,portMAX_DELAY);
   }
   hasPending=false;
  }
  if(status!=200){
   tls.stop();
   if(status<0)tls.cachedIp=IPAddress(0,0,0,0);
   if(hasPending&&pending.scan){
    Message failed{};strcpy(failed.body,"{\"scanResult\":\"ERROR\"}");
    xQueueSend(commands,&failed,portMAX_DELAY);hasPending=false;
   }
   vTaskDelay(pdMS_TO_TICKS(400));
  }
 }
}
void line(int row,String text){
 while(text.length()<16)text+=" ";
 lcd.setCursor(0,row);lcd.print(text.substring(0,16));
}
void setup(){
 Serial.begin(115200);
 pinMode(OUTPUT_PIN,OUTPUT);output(false);
 for(int p:{LED_GREEN,LED_YELLOW,LED_RED,BUZZER}){pinMode(p,OUTPUT);digitalWrite(p,LOW);}
 pinMode(FULL_SIGNAL_PIN,INPUT_PULLUP);pinMode(SHORT_SIM_PIN,INPUT_PULLUP);
 pinMode(FIRE_PIN,INPUT_PULLUP);pinMode(TOUCH_PIN,INPUT_PULLDOWN);
 attachInterrupt(digitalPinToInterrupt(FIRE_PIN),fireISR,FALLING);
 prefs.begin("charger",false);fault=prefs.getBool("fault",false);faultCode=prefs.getString("faultCode","FIRE_DETECTED");
 bootId=String((uint32_t)esp_random(),HEX);
 Wire.begin(SDA_PIN,SCL_PIN);Wire.setTimeOut(20);delay(300);lcd.init();lcd.backlight();
 line(0,"TramSac 7kW");line(1,"Khoi dong [##  ]");
 delay(400);
 SPI.begin(RFID_SCK,RFID_MISO,RFID_MOSI,RFID_SS);rfid.PCD_Init();
 byte reader=rfid.PCD_ReadRegister(MFRC522::VersionReg);
 bool rfidOk=reader!=0 && reader!=255;
 line(0,"Kiem tra module");line(1,rfidOk?"RFID: OK [####]":"RFID:LOI [####]");
 delay(500);
 outgoing=xQueueCreate(16,sizeof(Message));commands=xQueueCreate(8,sizeof(Message));
 WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);
 wifiMulti.addAP(WIFI_SSID,WIFI_PASSWORD);
 #ifdef WIFI_SSID_2
 wifiMulti.addAP(WIFI_SSID_2,WIFI_PASSWORD_2);
 #endif
 #ifdef WIFI_SSID_3
 wifiMulti.addAP(WIFI_SSID_3,WIFI_PASSWORD_3);
 #endif
 uint32_t wifiStart=millis();
 int dots=0;
 while(wifiMulti.run(1000)!=WL_CONNECTED && millis()-wifiStart<10000){
  if(digitalRead(FIRE_PIN)==LOW||digitalRead(SHORT_SIM_PIN)==LOW)break;
  String p="Dang ket noi";
  for(int i=0;i<(dots%4);i++)p+=".";
  line(0,"Ket noi WiFi");line(1,p);
  dots++;
  digitalWrite(LED_YELLOW,dots%2==0);
  delay(200);
 }
 digitalWrite(LED_YELLOW,LOW);
 if(WiFi.status()==WL_CONNECTED){
  ensureMdns();
  line(0,"WiFi: Da ket noi");line(1,WiFi.localIP().toString());
  delay(900);
  line(0,"Ket noi May chu");line(1,"Dang dong bo...");
 }else{
  line(0,"WiFi: Chua co");line(1,"Thu lai nen...");
  delay(700);
 }
 timeval initial={1767225600,0};settimeofday(&initial,nullptr);configTime(7*3600,0,"pool.ntp.org","time.google.com");
 xTaskCreate(network,"network",12288,nullptr,1,nullptr);
 lastDisplay=millis()-1100;
}
void loop(){
 uint32_t now=millis();
 bool edge;portENTER_CRITICAL(&mux);edge=fireEdge;fireEdge=false;portEXIT_CRITICAL(&mux);
 if(edge||digitalRead(FIRE_PIN)==LOW)trip();
 if(digitalRead(SHORT_SIM_PIN)==LOW){if(!shortSince)shortSince=now;if(now-shortSince>=50)trip("SHORT_CIRCUIT_SIMULATED");}else shortSince=0;
 if(charging&&digitalRead(FULL_SIGNAL_PIN)==LOW){
  if(!fullSince)fullSince=now;
  if(now-fullSince>=100){
   output(false);charging=false;fullAt=now;playingFull=true;
   lastDisplay=now-1100;event("CHARGE_COMPLETED","FULL_SIGNAL");
  }
 }else fullSince=0;
 if(digitalRead(FIRE_PIN)==HIGH&&digitalRead(SHORT_SIM_PIN)==HIGH){if(!clearAt)clearAt=now;}else clearAt=0;
 tickSound(millis());
 tickRgbLed(now);
 Message message;
 if(xQueueReceive(commands,&message,0)==pdTRUE){
  JsonDocument d;
  if(!deserializeJson(d,message.body)){
   if(d["epoch"].is<long>()){timeval tv={(long)d["epoch"],0};settimeofday(&tv,nullptr);}
   if(d["epoch"].is<long>())lastContact=now;
   if(charging && !fault && d["activeSession"]==session && d["epoch"].is<long>()){
    time_t extended=d["activeStopAt"]|0L;
    uint32_t limit=d["activeLimitMs"]|0U;
    if(time(nullptr)<stopAt && extended>stopAt && extended<=time(nullptr)+7800 && limit>0 && limit<=7800000UL){
     stopAt=extended;
     limitMs=limit;
    }
   }
   String scan=d["scanResult"]|"";
   if(scan=="WAIT"){
    earlyStage=0;earlyBooking="";
    waitText="Con "+String(d["minutes"]|0)+" phut";
    sound("1111");feedback(String("Lich sac ")+(d["startTime"]|""));
   }
   if(scan=="EARLY_CONFIRM"){
    earlyBooking=d["earlyBookingId"]|"";
    earlyStartTime=d["startTime"]|"";
    earlyMinutes=d["minutes"]|0;
    earlyEndTime=d["earlyEndTime"]|"";
    if(earlyBooking.length()){
     earlyStage=1;earlyAt=now;notice="";sound("110011");lastDisplay=now-1100;
    }
   }
   if(d["epoch"].is<long>()){
    uint32_t wait=d["cardWaitMs"]|0U;
    if(bool(wait)!=bool(cardWaitMs))lastDisplay=now-1100;
    cardWaitMs=wait;cardWaitAt=now;
    bool nextDisabled=d["pillarDisabled"]|false;
    bool nextMaint=d["pillarMaintenance"]|false;
    if(nextDisabled!=pillarDisabled||nextMaint!=pillarMaintenance){
     pillarDisabled=nextDisabled;
     pillarMaintenance=nextMaint;
     if(pillarDisabled||pillarMaintenance)sound("1100110011");
     lastDisplay=now-1100;
    }
    if(pillarDisabled||pillarMaintenance){
     String l1=d["lcdLine1"]|"";
     String l2=d["lcdLine2"]|"";
     if(l1.length())disabledLine1=l1;
     if(l2.length())disabledLine2=l2;
    }
    String nid=d["lcdNoticeId"]|"";
    if(nid.length()&&nid!=lastLcdNoticeId){
     lastLcdNoticeId=nid;
     serverLcdLine1=d["lcdLine1"]|"Thong bao tram";
     serverLcdLine2=d["lcdLine2"]|"Xem tren app";
     serverLcdAt=now;
     String tone=d["lcdTone"]|"INFO";
     sound(tone=="ALERT"?"1100110011":"110011");
     lastDisplay=now-1100;
    }
   }
   if(scan=="RETRY_WEB"){sound("111111111");feedback("Thu lai tren web");}
   if(scan=="DENIED"||scan=="NO_BOOKING"||scan=="ERROR"){
    sound("111111111");feedback(scan=="DENIED"?"The bi tu choi":scan=="NO_BOOKING"?"Chua co lich":"Loi - thu lai");
   }
   if(d["fireAcknowledged"].is<bool>()&&d["fireAcknowledged"].as<bool>())prefs.putBool("firePending",false);
   if(d["shortAcknowledged"]==true)prefs.putBool("shortPending",false);
   String action=d["command"]["type"]|"";String id=d["command"]["id"]|"";
   String previous=prefs.isKey("command")?prefs.getString("command",""):"";
   if(id.length()&&id!=previous){
    time_t clock=time(nullptr),expires=d["command"]["expiresAtEpoch"]|0L;
    String result="REJECTED";
    if(action=="STOP"&&(!charging||session==d["command"]["sessionId"].as<String>())){finishCharge();result="APPLIED";}
    else if(action=="RESET_FAULT"&&clearAt&&now-clearAt>=5000&&!charging){
     fault=false;faultCode="";beepsAt=0;prefs.putBool("fault",false);result="APPLIED";
    }else if(action=="START"&&!charging&&!fault&&digitalRead(FIRE_PIN)==HIGH&&digitalRead(SHORT_SIM_PIN)==HIGH&&digitalRead(FULL_SIGNAL_PIN)==HIGH&&clock>1700000000&&expires>clock){
     stopAt=d["command"]["stopAtEpoch"]|0L;
     session=d["command"]["sessionId"]|"";
     if(stopAt>clock&&stopAt<=clock+7800&&session.length()){
      JsonObject cmd=d["command"].as<JsonObject>();
      powerW=cmd["powerW"]|0U;
      limitMs=cmd["limitMs"]|0U;
      hasRate=cmd["priceVndPerKwh"].is<uint32_t>() && powerW==7000 && limitMs>0;
      priceVnd=cmd["priceVndPerKwh"]|0U;
      chargeSince=now;page=0;charging=true;output(true);sound("110011");feedback("");result="APPLIED";
     }
    }
    Serial.printf("CMD %s %s\n",action.c_str(),result.c_str());
    lastResult=result;prefs.putString("command",id);
    event("COMMAND_RESULT",id+":"+result);
   }else if(id.length()&&lastResult.length())event("COMMAND_RESULT",id+":"+lastResult);
  }
 }
 if(charging&&(now-lastContact>OFFLINE_STOP_MS||time(nullptr)>=stopAt||now-chargeSince>=7800000UL)){
  finishCharge();event("STOPPED");
 }
 if(earlyStage && (fault||charging||(earlyStage==1&&now-earlyAt>24000)||(earlyStage==2&&now-earlyAt>12000))){
  earlyStage=0;earlyBooking="";lastDisplay=now-1100;
 }
 bool touch=digitalRead(TOUCH_PIN)==HIGH;
 if(touch&&!wasTouch&&now-lastTouch>80){touchAt=now;held=false;sound("1");}
 if(touch&&!held&&now-touchAt>=1500){
  held=true;
  if(!fault&&earlyStage==1&&!charging){
   earlyStage=2;earlyAt=now;sound("11");lastDisplay=now-1100;
  }else if(!fault&&earlyStage==2&&!charging){
   String bid=earlyBooking;
   earlyStage=0;earlyBooking="";
   sound("110011");feedback("Dang bat dau...");
   event("EARLY_START_CONFIRM",bid);
  }else if(!fault&&page==2&&charging){
   event("STOP_REQUEST");
  }
 }
 if(!touch&&wasTouch){if(!held&&now-touchAt>=40){page=(page+1)%5;lastDisplay=now-1100;}lastTouch=now;}
 if(!touch&&page!=0&&lastTouch&&now-lastTouch>=15000){page=0;lastDisplay=now-1100;}
 wasTouch=touch;
 if((!lastScan||now-lastScan>=1800)&&!fault&&lastContact&&now-lastContact<OFFLINE_STOP_MS&&rfid.PICC_IsNewCardPresent()&&rfid.PICC_ReadCardSerial()){
  String uid;for(byte i=0;i<rfid.uid.size;i++){if(rfid.uid.uidByte[i]<16)uid+="0";uid+=String(rfid.uid.uidByte[i],HEX);}
  lastScan=now;sound("11");tickSound(now);feedback("Dang doc the...");
  Serial.println("RFID scan");event("RFID_SCAN",uid);rfid.PICC_HaltA();rfid.PCD_StopCrypto1();
 }
 bool online=lastContact&&now-lastContact<OFFLINE_STOP_MS;
 bool sensorClear=digitalRead(FIRE_PIN)==HIGH&&digitalRead(SHORT_SIM_PIN)==HIGH;
 bool maintVisual=online&&!charging&&pillarMaintenance&&(!fault||sensorClear);
 if(fault && !sensorClear){
  if(faultCode=="SHORT_CIRCUIT_SIMULATED"){
   bool blink=(now/250)%2==0;
   digitalWrite(LED_RED,blink);
   digitalWrite(LED_GREEN,blink);
   digitalWrite(LED_YELLOW,blink);
  }else{
   digitalWrite(LED_RED,HIGH);
   digitalWrite(LED_GREEN,LOW);
   digitalWrite(LED_YELLOW,LOW);
  }
 }else if(maintVisual){
  int step=(now/260)%3;
  digitalWrite(LED_GREEN,step==0);
  digitalWrite(LED_YELLOW,step==1);
  digitalWrite(LED_RED,step==2);
 }else if(fault && faultCode=="SHORT_CIRCUIT_SIMULATED"){
  bool blink=(now/250)%2==0;
  digitalWrite(LED_RED,blink);
  digitalWrite(LED_GREEN,blink);
  digitalWrite(LED_YELLOW,blink);
 }else{
  digitalWrite(LED_RED,fault||!online||(pillarDisabled&&!charging));
  digitalWrite(LED_GREEN,!fault&&online&&!charging&&!pillarDisabled);
  digitalWrite(LED_YELLOW,!fault&&charging);
 }
 if(millis()-lastDisplay>1000){
  lastDisplay=now;
  if(fault && !sensorClear){line(0,faultCode=="SHORT_CIRCUIT_SIMULATED"?"CANH BAO CHAP!":"CANH BAO LUA!");line(1,"Da ngat - Goi QL");}
  else if(page==4){
   bool wifiOk=WiFi.status()==WL_CONNECTED;
   byte reader=rfid.PCD_ReadRegister(MFRC522::VersionReg);
   bool rfidOk=reader!=0 && reader!=255;
   if(wifiOk){
    char wbuf[24];
    snprintf(wbuf,sizeof(wbuf),"WiFi:OK %4ddBm",(int)WiFi.RSSI());
    line(0,wbuf);
   }else{
    line(0,"WiFi:Mat ket noi");
   }
   char sbuf[24];
   snprintf(sbuf,sizeof(sbuf),"SRV:%s RFID:%s",online?"OK ":"LOI",rfidOk?"OK":"LOI");
   line(1,sbuf);
  }
  else if(!online){line(0,"Chua ket noi");line(1,"Khong the sac");}
  else if(serverLcdAt&&now-serverLcdAt<8000){line(0,serverLcdLine1);line(1,serverLcdLine2);}
  else if(maintVisual){line(0,disabledLine1);line(1,disabledLine2);}
  else if(fault){line(0,faultCode=="SHORT_CIRCUIT_SIMULATED"?"CANH BAO CHAP!":"CANH BAO LUA!");line(1,"Da ngat - Goi QL");}
  else if(pillarDisabled&&!charging){line(0,disabledLine1);line(1,disabledLine2);}
  else if(notice.startsWith("Lich sac")&&now-noticeAt<6000){line(0,notice);line(1,waitText);}
  else if(notice.length()&&now-noticeAt<2400){line(0,notice);line(1,charging?"Dang sac":"TramSac 7kW");}
  else if(earlyStage==1){
   if(((now-earlyAt)/3000)%2==0){
    line(0,"Lich luc "+earlyStartTime);
    line(1,"Cho con "+String(earlyMinutes)+" phut");
   }else{
    line(0,"Nhan giu de sac");
    line(1,"ngay -> "+earlyEndTime);
   }
  }
  else if(earlyStage==2){line(0,"Giu lan nua de");line(1,"xac nhan sac!");}
  else if(!charging&&now-cardWaitAt<cardWaitMs){
   line(0,"Quet the RFID");
   line(1,"Con "+String((cardWaitMs-(now-cardWaitAt)+999)/1000)+" giay");
  }
  else if(!charging&&fullAt&&now-fullAt<6000){line(0,"Da sac day!");line(1,"Cam on quy khach");}
  else if(charging&&page==0&&hasRate){
   // Match the server: round cumulative Wh, then round VND.
   uint32_t ms=min(now-chargeSince,limitMs);
   unsigned wh=(uint64_t(ms)*powerW+1800000ULL)/3600000ULL;
   unsigned long long fee=(uint64_t(wh)*priceVnd+500)/1000;
   char top[24],bottom[32];
   snprintf(top,sizeof(top),"%ukW ~%4u.%03ukWh",unsigned(powerW/1000),wh/1000,wh%1000);
   snprintf(bottom,sizeof(bottom),fee>99999999ULL?"~%11llu VND":"Tam:%8llu VND",fee);
   line(0,top);line(1,bottom);
   Serial.printf("LCD [%s] [%s] ms=%u\n",top,bottom,unsigned(ms));
  }
  else if(charging&&(page==1||page==0)){
   unsigned t=(now-chargeSince)/1000;
   char buf[24];snprintf(buf,sizeof(buf),"Time %02u:%02u:%02u",t/3600,t/60%60,t%60);
   line(0,"Dang sac "+session.substring(0,6));line(1,buf);
  }
  else if(page==0){
   struct tm tm;time_t t=time(nullptr);localtime_r(&t,&tm);char b[20];strftime(b,sizeof(b),"%d-%m%y|%H:%M:%S",&tm);
   line(0,b);line(1,"Moi ban quet the");
  }else if(page==3){
   line(0,charging?"Dau ra: DANG SAC":"Dau ra: DA NGAT");
   line(1,charging?"Cong suat: 7 kW":"Cong suat: 0 kW");
  }else if(page==1){line(0,charging?"Dang sac":"Cong dang trong");line(1,DEVICE_ID);}
  else {line(0,charging?"Giu de dung sac":"Dung the / App");line(1,charging?"Giu 1.5 giay":"de bat dau sac");}
 }
 if(now-lastTelemetry>=3000 && !uxQueueMessagesWaiting(outgoing)){
  lastTelemetry=now;
  JsonDocument d;d["type"]="TELEMETRY";d["bootId"]=bootId;d["sequence"]=++sequence;
  d["state"]=fault?"FAULT":charging?"CHARGING":"IDLE";
  d["canExtend"]=true;
  d["sessionId"]=session;d["outputEnabled"]=charging;
  d["elapsedMs"]=charging?millis()-chargeSince:elapsedMs;
  d["touch"]=touch;d["touchRecent"]=lastTouch && now-lastTouch<6000;
  d["rfidRecent"]=lastScan && now-lastScan<6000;
  byte reader=rfid.PCD_ReadRegister(MFRC522::VersionReg);
  d["rfidOnline"]=reader!=0 && reader!=255;
  d["logicMv"]=charging?3300:0;d["elapsedSec"]=charging?(now-chargeSince)/1000:0;
  d["full"]=digitalRead(FULL_SIGNAL_PIN)==LOW;d["shortInput"]=digitalRead(SHORT_SIM_PIN)==LOW;
  d["flameDetected"]=digitalRead(FIRE_PIN)==LOW;
  d["shortPending"]=prefs.getBool("shortPending",false);d["faultCode"]=fault?faultCode:"";
  d["firePending"]=prefs.getBool("firePending",false);d["meterWh"]=nullptr;enqueue(d);
 }
 delay(5);
}
