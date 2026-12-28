#include <Arduino.h>
#include <driver/gpio.h>
#include <Wire.h>
#include <SPI.h>
#include <LiquidCrystal_I2C.h>
#include <MFRC522.h>
#include "config.h"

MFRC522 reader(RFID_SS, RFID_RST);
LiquidCrystal_I2C* lcd=nullptr;
uint32_t started=0, lastPrint=0;
bool running=false, soundTest=false, lastTouch=false;
int previous=-1;

void setup(){
  pinMode(OUTPUT_PIN,OUTPUT);digitalWrite(OUTPUT_PIN,LOW);
  Serial.begin(115200);delay(200);Serial.println("UART ready");
  for(int pin:{LED_GREEN,LED_YELLOW,LED_RED,BUZZER}){
    pinMode(pin,OUTPUT);digitalWrite(pin,LOW);
  }
  for(int pin:{FIRE_PIN,FULL_SIGNAL_PIN,SHORT_SIM_PIN})pinMode(pin,INPUT_PULLUP);
  for(int pin:{OUTPUT_PIN,LED_GREEN,LED_YELLOW,LED_RED,BUZZER}) gpio_set_direction((gpio_num_t)pin,GPIO_MODE_INPUT_OUTPUT);
  pinMode(TOUCH_PIN,INPUT_PULLDOWN);
  Wire.begin(SDA_PIN,SCL_PIN);
  delay(300);
  Wire.setTimeOut(20);Serial.printf("SDA=%d SCL=%d\n",digitalRead(8),digitalRead(9));for(int retry=0;retry<8&&!lcd;retry++){delay(200);for(int addr:{0x27,0x3f}){
    Wire.beginTransmission(addr);
    if(Wire.endTransmission()==0){
      Serial.printf("I2C 0x%02X\n",addr);
      if(!lcd && (addr==0x27||addr==0x3f)){
        lcd=new LiquidCrystal_I2C(addr,16,2);lcd->init();lcd->backlight();
      }
    }
  }
  }
  Serial.println("SPI init");SPI.begin(RFID_SCK,RFID_MISO,RFID_MOSI,RFID_SS);reader.PCD_Init();
}
void loop(){
  const auto now=millis();
  bool fire=!digitalRead(FIRE_PIN),fault=!digitalRead(SHORT_SIM_PIN);
  bool full=!digitalRead(FULL_SIGNAL_PIN),touch=digitalRead(TOUCH_PIN);
  static uint32_t edges=0;
  static bool raw=false;
  static uint32_t changed=0;
  if(touch!=raw){raw=touch;changed=now;}
  touch=now-changed>=25?raw:lastTouch;
  if(touch!=lastTouch && now>1500) edges++;
  static int bias=-1;
  static uint32_t checked=0;
  if(!running && !soundTest && now-checked>=500){
    checked=now;
    pinMode(TOUCH_PIN,INPUT_PULLUP);
    delay(3);
    int up=digitalRead(TOUCH_PIN);
    pinMode(TOUCH_PIN,INPUT_PULLDOWN);
    delay(3);
    int down=digitalRead(TOUCH_PIN);
    int sample=2*up+down;
    if(sample!=bias)previous=-1;
    bias=sample;
    Serial.printf("GPIO6 pull-up=%d pull-down=%d edges=%u\n",up,down,edges);
  }
  int cmd=Serial.read();
  // Bench only: inject one input sample without driving sensor pins.
  if(cmd=='F') fire=true;
  if(cmd=='S') fault=true;
  if(cmd=='D') full=true;
  if(!running && !soundTest){
    if(cmd=='T'){started=now;running=true;}
    if(cmd=='B'||(touch && !lastTouch && now>5000)){started=now;soundTest=true;}
  }
  lastTouch=touch;
  unsigned elapsed=now-started;
  if(fire||fault||full||elapsed>=3600)running=false;
  if(fire||fault||elapsed>=3000)soundTest=false;
  bool buzz=soundTest && elapsed%1000<400;
  bool load=running && elapsed>=2400;
  digitalWrite(OUTPUT_PIN,load);
  digitalWrite(LED_GREEN,running&&elapsed<800);
  digitalWrite(LED_YELLOW,load||(running&&elapsed>=800&&elapsed<1600));
  digitalWrite(LED_RED,fire||fault||buzz||(running&&elapsed>=1600&&elapsed<2400));
  digitalWrite(BUZZER,buzz);
  delayMicroseconds(50);
  int state=fire+2*fault+4*full+8*touch+16*load+32*running+64*soundTest+128*buzz;
  if(state!=previous||now-lastPrint>=2000){
    Serial.printf("PINS G%d Y%d R%d B%d OUT%d FIRE%d SHORT%d FULL%d TOUCH%d\n",digitalRead(LED_GREEN),digitalRead(LED_YELLOW),digitalRead(LED_RED),digitalRead(BUZZER),digitalRead(OUTPUT_PIN),fire,fault,full,touch);
    lastPrint=now;
    Serial.printf("BUZZER GPIO%d commanded=%d pin=%d load=%d edges=%u\n",BUZZER,buzz,digitalRead(BUZZER),load,edges);
    Serial.printf("TEST LCD=%d RFID=0x%02X fire=%d short=%d full=%d touch=%d load=%d running=%d\n",
      lcd!=nullptr,reader.PCD_ReadRegister(MFRC522::VersionReg),fire,fault,full,touch,load,running);
    if(lcd && state!=previous){
      lcd->clear();lcd->printf("SIG6=%d N=%u",touch,edges);
      lcd->setCursor(0,1);lcd->print(fire?"CANH BAO LUA":fault?"MO PHONG CHAP":soundTest?"TEST COI GPIO18":full?"PIN DAY":load?"TEST LED TAI":running?"TEST LED / COI":bias==2?"SIG6 FLOAT":bias==3?"SIG6 HIGH":bias==0?"SIG6 LOW":"SIG6 CHECK");
    }
    previous=state;
  }
  if(!soundTest && !running && reader.PICC_IsNewCardPresent() && reader.PICC_ReadCardSerial()){
    Serial.println("RFID CARD OK");
    if(lcd){lcd->setCursor(0,1);lcd->print("Doc the OK      ");}
    reader.PICC_HaltA();reader.PCD_StopCrypto1();
  }
  delay(10);
}
