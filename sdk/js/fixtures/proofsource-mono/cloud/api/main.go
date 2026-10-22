package main

import (
	"log"
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
)

// Environment variables the api reads. Handler: see router.go (not this one).

// EnvPublicFormOrigins settings.
//
// These are documented here at length because ops reads this file.
const (
	// EnvPublicFormOrigins0: what it does, in a sentence or two.
	EnvPublicFormOrigins0 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_0"
	// EnvPublicFormOrigins1: what it does, in a sentence or two.
	EnvPublicFormOrigins1 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_1"
	// EnvPublicFormOrigins2: what it does, in a sentence or two.
	EnvPublicFormOrigins2 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_2"
	// EnvPublicFormOrigins3: what it does, in a sentence or two.
	EnvPublicFormOrigins3 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_3"
	// EnvPublicFormOrigins4: what it does, in a sentence or two.
	EnvPublicFormOrigins4 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_4"
	// EnvPublicFormOrigins5: what it does, in a sentence or two.
	EnvPublicFormOrigins5 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_5"
	// EnvPublicFormOrigins6: what it does, in a sentence or two.
	EnvPublicFormOrigins6 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_6"
	// EnvPublicFormOrigins7: what it does, in a sentence or two.
	EnvPublicFormOrigins7 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_7"
	// EnvPublicFormOrigins8: what it does, in a sentence or two.
	EnvPublicFormOrigins8 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_8"
	// EnvPublicFormOrigins9: what it does, in a sentence or two.
	EnvPublicFormOrigins9 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_9"
	// EnvPublicFormOrigins10: what it does, in a sentence or two.
	EnvPublicFormOrigins10 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_10"
	// EnvPublicFormOrigins11: what it does, in a sentence or two.
	EnvPublicFormOrigins11 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_11"
	// EnvPublicFormOrigins12: what it does, in a sentence or two.
	EnvPublicFormOrigins12 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_12"
	// EnvPublicFormOrigins13: what it does, in a sentence or two.
	EnvPublicFormOrigins13 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_13"
	// EnvPublicFormOrigins14: what it does, in a sentence or two.
	EnvPublicFormOrigins14 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_14"
	// EnvPublicFormOrigins15: what it does, in a sentence or two.
	EnvPublicFormOrigins15 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_15"
	// EnvPublicFormOrigins16: what it does, in a sentence or two.
	EnvPublicFormOrigins16 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_16"
	// EnvPublicFormOrigins17: what it does, in a sentence or two.
	EnvPublicFormOrigins17 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_17"
	// EnvPublicFormOrigins18: what it does, in a sentence or two.
	EnvPublicFormOrigins18 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_18"
	// EnvPublicFormOrigins19: what it does, in a sentence or two.
	EnvPublicFormOrigins19 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_19"
	// EnvPublicFormOrigins20: what it does, in a sentence or two.
	EnvPublicFormOrigins20 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_20"
	// EnvPublicFormOrigins21: what it does, in a sentence or two.
	EnvPublicFormOrigins21 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_21"
	// EnvPublicFormOrigins22: what it does, in a sentence or two.
	EnvPublicFormOrigins22 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_22"
	// EnvPublicFormOrigins23: what it does, in a sentence or two.
	EnvPublicFormOrigins23 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_23"
	// EnvPublicFormOrigins24: what it does, in a sentence or two.
	EnvPublicFormOrigins24 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_24"
	// EnvPublicFormOrigins25: what it does, in a sentence or two.
	EnvPublicFormOrigins25 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_25"
	// EnvPublicFormOrigins26: what it does, in a sentence or two.
	EnvPublicFormOrigins26 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_26"
	// EnvPublicFormOrigins27: what it does, in a sentence or two.
	EnvPublicFormOrigins27 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_27"
	// EnvPublicFormOrigins28: what it does, in a sentence or two.
	EnvPublicFormOrigins28 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_28"
	// EnvPublicFormOrigins29: what it does, in a sentence or two.
	EnvPublicFormOrigins29 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_29"
	// EnvPublicFormOrigins30: what it does, in a sentence or two.
	EnvPublicFormOrigins30 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_30"
	// EnvPublicFormOrigins31: what it does, in a sentence or two.
	EnvPublicFormOrigins31 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_31"
	// EnvPublicFormOrigins32: what it does, in a sentence or two.
	EnvPublicFormOrigins32 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_32"
	// EnvPublicFormOrigins33: what it does, in a sentence or two.
	EnvPublicFormOrigins33 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_33"
	// EnvPublicFormOrigins34: what it does, in a sentence or two.
	EnvPublicFormOrigins34 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_34"
	// EnvPublicFormOrigins35: what it does, in a sentence or two.
	EnvPublicFormOrigins35 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_35"
	// EnvPublicFormOrigins36: what it does, in a sentence or two.
	EnvPublicFormOrigins36 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_36"
	// EnvPublicFormOrigins37: what it does, in a sentence or two.
	EnvPublicFormOrigins37 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_37"
	// EnvPublicFormOrigins38: what it does, in a sentence or two.
	EnvPublicFormOrigins38 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_38"
	// EnvPublicFormOrigins39: what it does, in a sentence or two.
	EnvPublicFormOrigins39 = "PROOFSOURCE_ENVPUBLICFORMORIGINS_39"
)

// EnvStatusSourceURL settings.
//
// These are documented here at length because ops reads this file.
const (
	// EnvStatusSourceURL0: what it does, in a sentence or two.
	EnvStatusSourceURL0 = "PROOFSOURCE_ENVSTATUSSOURCEURL_0"
	// EnvStatusSourceURL1: what it does, in a sentence or two.
	EnvStatusSourceURL1 = "PROOFSOURCE_ENVSTATUSSOURCEURL_1"
	// EnvStatusSourceURL2: what it does, in a sentence or two.
	EnvStatusSourceURL2 = "PROOFSOURCE_ENVSTATUSSOURCEURL_2"
	// EnvStatusSourceURL3: what it does, in a sentence or two.
	EnvStatusSourceURL3 = "PROOFSOURCE_ENVSTATUSSOURCEURL_3"
	// EnvStatusSourceURL4: what it does, in a sentence or two.
	EnvStatusSourceURL4 = "PROOFSOURCE_ENVSTATUSSOURCEURL_4"
	// EnvStatusSourceURL5: what it does, in a sentence or two.
	EnvStatusSourceURL5 = "PROOFSOURCE_ENVSTATUSSOURCEURL_5"
	// EnvStatusSourceURL6: what it does, in a sentence or two.
	EnvStatusSourceURL6 = "PROOFSOURCE_ENVSTATUSSOURCEURL_6"
	// EnvStatusSourceURL7: what it does, in a sentence or two.
	EnvStatusSourceURL7 = "PROOFSOURCE_ENVSTATUSSOURCEURL_7"
	// EnvStatusSourceURL8: what it does, in a sentence or two.
	EnvStatusSourceURL8 = "PROOFSOURCE_ENVSTATUSSOURCEURL_8"
	// EnvStatusSourceURL9: what it does, in a sentence or two.
	EnvStatusSourceURL9 = "PROOFSOURCE_ENVSTATUSSOURCEURL_9"
	// EnvStatusSourceURL10: what it does, in a sentence or two.
	EnvStatusSourceURL10 = "PROOFSOURCE_ENVSTATUSSOURCEURL_10"
	// EnvStatusSourceURL11: what it does, in a sentence or two.
	EnvStatusSourceURL11 = "PROOFSOURCE_ENVSTATUSSOURCEURL_11"
	// EnvStatusSourceURL12: what it does, in a sentence or two.
	EnvStatusSourceURL12 = "PROOFSOURCE_ENVSTATUSSOURCEURL_12"
	// EnvStatusSourceURL13: what it does, in a sentence or two.
	EnvStatusSourceURL13 = "PROOFSOURCE_ENVSTATUSSOURCEURL_13"
	// EnvStatusSourceURL14: what it does, in a sentence or two.
	EnvStatusSourceURL14 = "PROOFSOURCE_ENVSTATUSSOURCEURL_14"
	// EnvStatusSourceURL15: what it does, in a sentence or two.
	EnvStatusSourceURL15 = "PROOFSOURCE_ENVSTATUSSOURCEURL_15"
	// EnvStatusSourceURL16: what it does, in a sentence or two.
	EnvStatusSourceURL16 = "PROOFSOURCE_ENVSTATUSSOURCEURL_16"
	// EnvStatusSourceURL17: what it does, in a sentence or two.
	EnvStatusSourceURL17 = "PROOFSOURCE_ENVSTATUSSOURCEURL_17"
	// EnvStatusSourceURL18: what it does, in a sentence or two.
	EnvStatusSourceURL18 = "PROOFSOURCE_ENVSTATUSSOURCEURL_18"
	// EnvStatusSourceURL19: what it does, in a sentence or two.
	EnvStatusSourceURL19 = "PROOFSOURCE_ENVSTATUSSOURCEURL_19"
	// EnvStatusSourceURL20: what it does, in a sentence or two.
	EnvStatusSourceURL20 = "PROOFSOURCE_ENVSTATUSSOURCEURL_20"
	// EnvStatusSourceURL21: what it does, in a sentence or two.
	EnvStatusSourceURL21 = "PROOFSOURCE_ENVSTATUSSOURCEURL_21"
	// EnvStatusSourceURL22: what it does, in a sentence or two.
	EnvStatusSourceURL22 = "PROOFSOURCE_ENVSTATUSSOURCEURL_22"
	// EnvStatusSourceURL23: what it does, in a sentence or two.
	EnvStatusSourceURL23 = "PROOFSOURCE_ENVSTATUSSOURCEURL_23"
	// EnvStatusSourceURL24: what it does, in a sentence or two.
	EnvStatusSourceURL24 = "PROOFSOURCE_ENVSTATUSSOURCEURL_24"
	// EnvStatusSourceURL25: what it does, in a sentence or two.
	EnvStatusSourceURL25 = "PROOFSOURCE_ENVSTATUSSOURCEURL_25"
	// EnvStatusSourceURL26: what it does, in a sentence or two.
	EnvStatusSourceURL26 = "PROOFSOURCE_ENVSTATUSSOURCEURL_26"
	// EnvStatusSourceURL27: what it does, in a sentence or two.
	EnvStatusSourceURL27 = "PROOFSOURCE_ENVSTATUSSOURCEURL_27"
	// EnvStatusSourceURL28: what it does, in a sentence or two.
	EnvStatusSourceURL28 = "PROOFSOURCE_ENVSTATUSSOURCEURL_28"
	// EnvStatusSourceURL29: what it does, in a sentence or two.
	EnvStatusSourceURL29 = "PROOFSOURCE_ENVSTATUSSOURCEURL_29"
	// EnvStatusSourceURL30: what it does, in a sentence or two.
	EnvStatusSourceURL30 = "PROOFSOURCE_ENVSTATUSSOURCEURL_30"
	// EnvStatusSourceURL31: what it does, in a sentence or two.
	EnvStatusSourceURL31 = "PROOFSOURCE_ENVSTATUSSOURCEURL_31"
	// EnvStatusSourceURL32: what it does, in a sentence or two.
	EnvStatusSourceURL32 = "PROOFSOURCE_ENVSTATUSSOURCEURL_32"
	// EnvStatusSourceURL33: what it does, in a sentence or two.
	EnvStatusSourceURL33 = "PROOFSOURCE_ENVSTATUSSOURCEURL_33"
	// EnvStatusSourceURL34: what it does, in a sentence or two.
	EnvStatusSourceURL34 = "PROOFSOURCE_ENVSTATUSSOURCEURL_34"
	// EnvStatusSourceURL35: what it does, in a sentence or two.
	EnvStatusSourceURL35 = "PROOFSOURCE_ENVSTATUSSOURCEURL_35"
	// EnvStatusSourceURL36: what it does, in a sentence or two.
	EnvStatusSourceURL36 = "PROOFSOURCE_ENVSTATUSSOURCEURL_36"
	// EnvStatusSourceURL37: what it does, in a sentence or two.
	EnvStatusSourceURL37 = "PROOFSOURCE_ENVSTATUSSOURCEURL_37"
	// EnvStatusSourceURL38: what it does, in a sentence or two.
	EnvStatusSourceURL38 = "PROOFSOURCE_ENVSTATUSSOURCEURL_38"
	// EnvStatusSourceURL39: what it does, in a sentence or two.
	EnvStatusSourceURL39 = "PROOFSOURCE_ENVSTATUSSOURCEURL_39"
)

// EnvVercel settings.
//
// These are documented here at length because ops reads this file.
const (
	// EnvVercel0: what it does, in a sentence or two.
	EnvVercel0 = "PROOFSOURCE_ENVVERCEL_0"
	// EnvVercel1: what it does, in a sentence or two.
	EnvVercel1 = "PROOFSOURCE_ENVVERCEL_1"
	// EnvVercel2: what it does, in a sentence or two.
	EnvVercel2 = "PROOFSOURCE_ENVVERCEL_2"
	// EnvVercel3: what it does, in a sentence or two.
	EnvVercel3 = "PROOFSOURCE_ENVVERCEL_3"
	// EnvVercel4: what it does, in a sentence or two.
	EnvVercel4 = "PROOFSOURCE_ENVVERCEL_4"
	// EnvVercel5: what it does, in a sentence or two.
	EnvVercel5 = "PROOFSOURCE_ENVVERCEL_5"
	// EnvVercel6: what it does, in a sentence or two.
	EnvVercel6 = "PROOFSOURCE_ENVVERCEL_6"
	// EnvVercel7: what it does, in a sentence or two.
	EnvVercel7 = "PROOFSOURCE_ENVVERCEL_7"
	// EnvVercel8: what it does, in a sentence or two.
	EnvVercel8 = "PROOFSOURCE_ENVVERCEL_8"
	// EnvVercel9: what it does, in a sentence or two.
	EnvVercel9 = "PROOFSOURCE_ENVVERCEL_9"
	// EnvVercel10: what it does, in a sentence or two.
	EnvVercel10 = "PROOFSOURCE_ENVVERCEL_10"
	// EnvVercel11: what it does, in a sentence or two.
	EnvVercel11 = "PROOFSOURCE_ENVVERCEL_11"
	// EnvVercel12: what it does, in a sentence or two.
	EnvVercel12 = "PROOFSOURCE_ENVVERCEL_12"
	// EnvVercel13: what it does, in a sentence or two.
	EnvVercel13 = "PROOFSOURCE_ENVVERCEL_13"
	// EnvVercel14: what it does, in a sentence or two.
	EnvVercel14 = "PROOFSOURCE_ENVVERCEL_14"
	// EnvVercel15: what it does, in a sentence or two.
	EnvVercel15 = "PROOFSOURCE_ENVVERCEL_15"
	// EnvVercel16: what it does, in a sentence or two.
	EnvVercel16 = "PROOFSOURCE_ENVVERCEL_16"
	// EnvVercel17: what it does, in a sentence or two.
	EnvVercel17 = "PROOFSOURCE_ENVVERCEL_17"
	// EnvVercel18: what it does, in a sentence or two.
	EnvVercel18 = "PROOFSOURCE_ENVVERCEL_18"
	// EnvVercel19: what it does, in a sentence or two.
	EnvVercel19 = "PROOFSOURCE_ENVVERCEL_19"
	// EnvVercel20: what it does, in a sentence or two.
	EnvVercel20 = "PROOFSOURCE_ENVVERCEL_20"
	// EnvVercel21: what it does, in a sentence or two.
	EnvVercel21 = "PROOFSOURCE_ENVVERCEL_21"
	// EnvVercel22: what it does, in a sentence or two.
	EnvVercel22 = "PROOFSOURCE_ENVVERCEL_22"
	// EnvVercel23: what it does, in a sentence or two.
	EnvVercel23 = "PROOFSOURCE_ENVVERCEL_23"
	// EnvVercel24: what it does, in a sentence or two.
	EnvVercel24 = "PROOFSOURCE_ENVVERCEL_24"
	// EnvVercel25: what it does, in a sentence or two.
	EnvVercel25 = "PROOFSOURCE_ENVVERCEL_25"
	// EnvVercel26: what it does, in a sentence or two.
	EnvVercel26 = "PROOFSOURCE_ENVVERCEL_26"
	// EnvVercel27: what it does, in a sentence or two.
	EnvVercel27 = "PROOFSOURCE_ENVVERCEL_27"
	// EnvVercel28: what it does, in a sentence or two.
	EnvVercel28 = "PROOFSOURCE_ENVVERCEL_28"
	// EnvVercel29: what it does, in a sentence or two.
	EnvVercel29 = "PROOFSOURCE_ENVVERCEL_29"
	// EnvVercel30: what it does, in a sentence or two.
	EnvVercel30 = "PROOFSOURCE_ENVVERCEL_30"
	// EnvVercel31: what it does, in a sentence or two.
	EnvVercel31 = "PROOFSOURCE_ENVVERCEL_31"
	// EnvVercel32: what it does, in a sentence or two.
	EnvVercel32 = "PROOFSOURCE_ENVVERCEL_32"
	// EnvVercel33: what it does, in a sentence or two.
	EnvVercel33 = "PROOFSOURCE_ENVVERCEL_33"
	// EnvVercel34: what it does, in a sentence or two.
	EnvVercel34 = "PROOFSOURCE_ENVVERCEL_34"
	// EnvVercel35: what it does, in a sentence or two.
	EnvVercel35 = "PROOFSOURCE_ENVVERCEL_35"
	// EnvVercel36: what it does, in a sentence or two.
	EnvVercel36 = "PROOFSOURCE_ENVVERCEL_36"
	// EnvVercel37: what it does, in a sentence or two.
	EnvVercel37 = "PROOFSOURCE_ENVVERCEL_37"
	// EnvVercel38: what it does, in a sentence or two.
	EnvVercel38 = "PROOFSOURCE_ENVVERCEL_38"
	// EnvVercel39: what it does, in a sentence or two.
	EnvVercel39 = "PROOFSOURCE_ENVVERCEL_39"
)

// EnvDataForSEO settings.
//
// These are documented here at length because ops reads this file.
const (
	// EnvDataForSEO0: what it does, in a sentence or two.
	EnvDataForSEO0 = "PROOFSOURCE_ENVDATAFORSEO_0"
	// EnvDataForSEO1: what it does, in a sentence or two.
	EnvDataForSEO1 = "PROOFSOURCE_ENVDATAFORSEO_1"
	// EnvDataForSEO2: what it does, in a sentence or two.
	EnvDataForSEO2 = "PROOFSOURCE_ENVDATAFORSEO_2"
	// EnvDataForSEO3: what it does, in a sentence or two.
	EnvDataForSEO3 = "PROOFSOURCE_ENVDATAFORSEO_3"
	// EnvDataForSEO4: what it does, in a sentence or two.
	EnvDataForSEO4 = "PROOFSOURCE_ENVDATAFORSEO_4"
	// EnvDataForSEO5: what it does, in a sentence or two.
	EnvDataForSEO5 = "PROOFSOURCE_ENVDATAFORSEO_5"
	// EnvDataForSEO6: what it does, in a sentence or two.
	EnvDataForSEO6 = "PROOFSOURCE_ENVDATAFORSEO_6"
	// EnvDataForSEO7: what it does, in a sentence or two.
	EnvDataForSEO7 = "PROOFSOURCE_ENVDATAFORSEO_7"
	// EnvDataForSEO8: what it does, in a sentence or two.
	EnvDataForSEO8 = "PROOFSOURCE_ENVDATAFORSEO_8"
	// EnvDataForSEO9: what it does, in a sentence or two.
	EnvDataForSEO9 = "PROOFSOURCE_ENVDATAFORSEO_9"
	// EnvDataForSEO10: what it does, in a sentence or two.
	EnvDataForSEO10 = "PROOFSOURCE_ENVDATAFORSEO_10"
	// EnvDataForSEO11: what it does, in a sentence or two.
	EnvDataForSEO11 = "PROOFSOURCE_ENVDATAFORSEO_11"
	// EnvDataForSEO12: what it does, in a sentence or two.
	EnvDataForSEO12 = "PROOFSOURCE_ENVDATAFORSEO_12"
	// EnvDataForSEO13: what it does, in a sentence or two.
	EnvDataForSEO13 = "PROOFSOURCE_ENVDATAFORSEO_13"
	// EnvDataForSEO14: what it does, in a sentence or two.
	EnvDataForSEO14 = "PROOFSOURCE_ENVDATAFORSEO_14"
	// EnvDataForSEO15: what it does, in a sentence or two.
	EnvDataForSEO15 = "PROOFSOURCE_ENVDATAFORSEO_15"
	// EnvDataForSEO16: what it does, in a sentence or two.
	EnvDataForSEO16 = "PROOFSOURCE_ENVDATAFORSEO_16"
	// EnvDataForSEO17: what it does, in a sentence or two.
	EnvDataForSEO17 = "PROOFSOURCE_ENVDATAFORSEO_17"
	// EnvDataForSEO18: what it does, in a sentence or two.
	EnvDataForSEO18 = "PROOFSOURCE_ENVDATAFORSEO_18"
	// EnvDataForSEO19: what it does, in a sentence or two.
	EnvDataForSEO19 = "PROOFSOURCE_ENVDATAFORSEO_19"
	// EnvDataForSEO20: what it does, in a sentence or two.
	EnvDataForSEO20 = "PROOFSOURCE_ENVDATAFORSEO_20"
	// EnvDataForSEO21: what it does, in a sentence or two.
	EnvDataForSEO21 = "PROOFSOURCE_ENVDATAFORSEO_21"
	// EnvDataForSEO22: what it does, in a sentence or two.
	EnvDataForSEO22 = "PROOFSOURCE_ENVDATAFORSEO_22"
	// EnvDataForSEO23: what it does, in a sentence or two.
	EnvDataForSEO23 = "PROOFSOURCE_ENVDATAFORSEO_23"
	// EnvDataForSEO24: what it does, in a sentence or two.
	EnvDataForSEO24 = "PROOFSOURCE_ENVDATAFORSEO_24"
	// EnvDataForSEO25: what it does, in a sentence or two.
	EnvDataForSEO25 = "PROOFSOURCE_ENVDATAFORSEO_25"
	// EnvDataForSEO26: what it does, in a sentence or two.
	EnvDataForSEO26 = "PROOFSOURCE_ENVDATAFORSEO_26"
	// EnvDataForSEO27: what it does, in a sentence or two.
	EnvDataForSEO27 = "PROOFSOURCE_ENVDATAFORSEO_27"
	// EnvDataForSEO28: what it does, in a sentence or two.
	EnvDataForSEO28 = "PROOFSOURCE_ENVDATAFORSEO_28"
	// EnvDataForSEO29: what it does, in a sentence or two.
	EnvDataForSEO29 = "PROOFSOURCE_ENVDATAFORSEO_29"
	// EnvDataForSEO30: what it does, in a sentence or two.
	EnvDataForSEO30 = "PROOFSOURCE_ENVDATAFORSEO_30"
	// EnvDataForSEO31: what it does, in a sentence or two.
	EnvDataForSEO31 = "PROOFSOURCE_ENVDATAFORSEO_31"
	// EnvDataForSEO32: what it does, in a sentence or two.
	EnvDataForSEO32 = "PROOFSOURCE_ENVDATAFORSEO_32"
	// EnvDataForSEO33: what it does, in a sentence or two.
	EnvDataForSEO33 = "PROOFSOURCE_ENVDATAFORSEO_33"
	// EnvDataForSEO34: what it does, in a sentence or two.
	EnvDataForSEO34 = "PROOFSOURCE_ENVDATAFORSEO_34"
	// EnvDataForSEO35: what it does, in a sentence or two.
	EnvDataForSEO35 = "PROOFSOURCE_ENVDATAFORSEO_35"
	// EnvDataForSEO36: what it does, in a sentence or two.
	EnvDataForSEO36 = "PROOFSOURCE_ENVDATAFORSEO_36"
	// EnvDataForSEO37: what it does, in a sentence or two.
	EnvDataForSEO37 = "PROOFSOURCE_ENVDATAFORSEO_37"
	// EnvDataForSEO38: what it does, in a sentence or two.
	EnvDataForSEO38 = "PROOFSOURCE_ENVDATAFORSEO_38"
	// EnvDataForSEO39: what it does, in a sentence or two.
	EnvDataForSEO39 = "PROOFSOURCE_ENVDATAFORSEO_39"
)

// EnvOpenAIKey settings.
//
// These are documented here at length because ops reads this file.
const (
	// EnvOpenAIKey0: what it does, in a sentence or two.
	EnvOpenAIKey0 = "PROOFSOURCE_ENVOPENAIKEY_0"
	// EnvOpenAIKey1: what it does, in a sentence or two.
	EnvOpenAIKey1 = "PROOFSOURCE_ENVOPENAIKEY_1"
	// EnvOpenAIKey2: what it does, in a sentence or two.
	EnvOpenAIKey2 = "PROOFSOURCE_ENVOPENAIKEY_2"
	// EnvOpenAIKey3: what it does, in a sentence or two.
	EnvOpenAIKey3 = "PROOFSOURCE_ENVOPENAIKEY_3"
	// EnvOpenAIKey4: what it does, in a sentence or two.
	EnvOpenAIKey4 = "PROOFSOURCE_ENVOPENAIKEY_4"
	// EnvOpenAIKey5: what it does, in a sentence or two.
	EnvOpenAIKey5 = "PROOFSOURCE_ENVOPENAIKEY_5"
	// EnvOpenAIKey6: what it does, in a sentence or two.
	EnvOpenAIKey6 = "PROOFSOURCE_ENVOPENAIKEY_6"
	// EnvOpenAIKey7: what it does, in a sentence or two.
	EnvOpenAIKey7 = "PROOFSOURCE_ENVOPENAIKEY_7"
	// EnvOpenAIKey8: what it does, in a sentence or two.
	EnvOpenAIKey8 = "PROOFSOURCE_ENVOPENAIKEY_8"
	// EnvOpenAIKey9: what it does, in a sentence or two.
	EnvOpenAIKey9 = "PROOFSOURCE_ENVOPENAIKEY_9"
	// EnvOpenAIKey10: what it does, in a sentence or two.
	EnvOpenAIKey10 = "PROOFSOURCE_ENVOPENAIKEY_10"
	// EnvOpenAIKey11: what it does, in a sentence or two.
	EnvOpenAIKey11 = "PROOFSOURCE_ENVOPENAIKEY_11"
	// EnvOpenAIKey12: what it does, in a sentence or two.
	EnvOpenAIKey12 = "PROOFSOURCE_ENVOPENAIKEY_12"
	// EnvOpenAIKey13: what it does, in a sentence or two.
	EnvOpenAIKey13 = "PROOFSOURCE_ENVOPENAIKEY_13"
	// EnvOpenAIKey14: what it does, in a sentence or two.
	EnvOpenAIKey14 = "PROOFSOURCE_ENVOPENAIKEY_14"
	// EnvOpenAIKey15: what it does, in a sentence or two.
	EnvOpenAIKey15 = "PROOFSOURCE_ENVOPENAIKEY_15"
	// EnvOpenAIKey16: what it does, in a sentence or two.
	EnvOpenAIKey16 = "PROOFSOURCE_ENVOPENAIKEY_16"
	// EnvOpenAIKey17: what it does, in a sentence or two.
	EnvOpenAIKey17 = "PROOFSOURCE_ENVOPENAIKEY_17"
	// EnvOpenAIKey18: what it does, in a sentence or two.
	EnvOpenAIKey18 = "PROOFSOURCE_ENVOPENAIKEY_18"
	// EnvOpenAIKey19: what it does, in a sentence or two.
	EnvOpenAIKey19 = "PROOFSOURCE_ENVOPENAIKEY_19"
	// EnvOpenAIKey20: what it does, in a sentence or two.
	EnvOpenAIKey20 = "PROOFSOURCE_ENVOPENAIKEY_20"
	// EnvOpenAIKey21: what it does, in a sentence or two.
	EnvOpenAIKey21 = "PROOFSOURCE_ENVOPENAIKEY_21"
	// EnvOpenAIKey22: what it does, in a sentence or two.
	EnvOpenAIKey22 = "PROOFSOURCE_ENVOPENAIKEY_22"
	// EnvOpenAIKey23: what it does, in a sentence or two.
	EnvOpenAIKey23 = "PROOFSOURCE_ENVOPENAIKEY_23"
	// EnvOpenAIKey24: what it does, in a sentence or two.
	EnvOpenAIKey24 = "PROOFSOURCE_ENVOPENAIKEY_24"
	// EnvOpenAIKey25: what it does, in a sentence or two.
	EnvOpenAIKey25 = "PROOFSOURCE_ENVOPENAIKEY_25"
	// EnvOpenAIKey26: what it does, in a sentence or two.
	EnvOpenAIKey26 = "PROOFSOURCE_ENVOPENAIKEY_26"
	// EnvOpenAIKey27: what it does, in a sentence or two.
	EnvOpenAIKey27 = "PROOFSOURCE_ENVOPENAIKEY_27"
	// EnvOpenAIKey28: what it does, in a sentence or two.
	EnvOpenAIKey28 = "PROOFSOURCE_ENVOPENAIKEY_28"
	// EnvOpenAIKey29: what it does, in a sentence or two.
	EnvOpenAIKey29 = "PROOFSOURCE_ENVOPENAIKEY_29"
	// EnvOpenAIKey30: what it does, in a sentence or two.
	EnvOpenAIKey30 = "PROOFSOURCE_ENVOPENAIKEY_30"
	// EnvOpenAIKey31: what it does, in a sentence or two.
	EnvOpenAIKey31 = "PROOFSOURCE_ENVOPENAIKEY_31"
	// EnvOpenAIKey32: what it does, in a sentence or two.
	EnvOpenAIKey32 = "PROOFSOURCE_ENVOPENAIKEY_32"
	// EnvOpenAIKey33: what it does, in a sentence or two.
	EnvOpenAIKey33 = "PROOFSOURCE_ENVOPENAIKEY_33"
	// EnvOpenAIKey34: what it does, in a sentence or two.
	EnvOpenAIKey34 = "PROOFSOURCE_ENVOPENAIKEY_34"
	// EnvOpenAIKey35: what it does, in a sentence or two.
	EnvOpenAIKey35 = "PROOFSOURCE_ENVOPENAIKEY_35"
	// EnvOpenAIKey36: what it does, in a sentence or two.
	EnvOpenAIKey36 = "PROOFSOURCE_ENVOPENAIKEY_36"
	// EnvOpenAIKey37: what it does, in a sentence or two.
	EnvOpenAIKey37 = "PROOFSOURCE_ENVOPENAIKEY_37"
	// EnvOpenAIKey38: what it does, in a sentence or two.
	EnvOpenAIKey38 = "PROOFSOURCE_ENVOPENAIKEY_38"
	// EnvOpenAIKey39: what it does, in a sentence or two.
	EnvOpenAIKey39 = "PROOFSOURCE_ENVOPENAIKEY_39"
)

func newRouter() *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	return r
}

func main() {
	router := newRouter()
	port := os.Getenv("PORT")
	srv := &http.Server{
		Addr:    ":" + port,
		Handler: router,
	}
	log.Fatal(srv.ListenAndServe())
}

// helper after main: another Handler: field that must stay as it is.
func probe() *http.Server {
	return &http.Server{Handler: http.NotFoundHandler()}
}
