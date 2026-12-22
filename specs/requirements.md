This document outlines the requirements for the VideoAgent-MultiScenario project.

It is meant to showcase the capabilities of gpt-live-1.2 model in Azure OpenAI available in Microsoft Foundry. I need to showcase how it can demonstrate native duplex video as well as audio communication in real-time.

I want this workspace to serve as a generic template for building applications that leverage real-time video and audio communication using the gpt-live-1.2 model in Microsoft Foundry.
The Ux should provide for a scenario selector, and allow users to switch between different real-time communication scenarios seamlessly, so that its applicability to different use cases can be done effectively.

The key capabilities that must be demonstrated by this project include:
- Live, duplex, video communication using the gpt-live-1.2 model.
- Live, duplex audio communication using the gpt-live-1.2 model.
- Function calling integration for each scenario to call tools for specific tasks. The tool calling will be distinct and separated for each scenario to ensure proper handling of different tasks.
- Support for neural voice use when performing TTS (Text-to-Speech)
- The UI should display the streaming text response of what is being spoken by the Agent.
- The gpt-live-transcribe model could be used to convert spoken audio into text in real-time, enabling live transcription and enhancing the overall communication experience, by showing this as a chat conversation between the Agent and the user.
In the UI, display the live video feed of what the user is showing, in the UI, for visual correlation of how the Agent interprets the visual input.
- The parameters for the duplex video and audio conversation must be declarative, allowing for easy configuration and customization of the communication settings, without having to change the code.


The solution design should be done in such a way that all the common and generic components for real-time video and audio communication are reusable across different scenarios, minimizing duplication and ensuring consistency in the implementation.
Additionally, the architecture should allow for easy integration of new scenarios without requiring significant changes to the existing components.
The design should also consider scalability and performance, ensuring that the system can handle multiple concurrent real-time communication sessions efficiently.

The Solution project structure has to follow all the best practices followed in SWE, including modular design, separation of concerns, proper naming conventions, and maintainable code organization.
Additionally, proper documentation and code comments should be provided to ensure that the implementation is easily understandable and maintainable by other developers.
The project should also include clear guidelines for adding new scenarios, configuring real-time communication settings, and extending the functionality of the application.








## Access to the model

The Foundry project url: https://ai-foundry-common-ihub.services.ai.azure.com
The model name: gpt-live-1.2

## Authentication Details

Authentication to access the Foundry project is managed through Managed Identity or Entra. No API Keys are required. Ensure that your identity has the necessary permissions to access the project and the gpt-live-1.2 model.



## Reference Documentation:

Blog article about this model : https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-live-1-2-in-microsoft-foundry-smarter-more-steerable-real-time-voice/4583700

OpenAI's documentation on using the gpt-live-1.2 model and APIs: https://developers.openai.com/api/docs/guides/live  and https://openai.com/index/introducing-gpt-live-1-2/

https://developers.openai.com/api/docs/models/gpt-live-1.2

Speech Eagerness: https://developers.openai.com/api/docs/guides/live-conversations#choose-when-to-start-a-reply

WebRTC, Sharing video, etc - https://developers.openai.com/api/docs/guides/voice-webrtc?api=live#share-video

Prompt gpt-live - https://developers.openai.com/api/docs/guides/live-prompting#help-a-caller-with-what-they-show-you

Configure delegation - https://developers.openai.com/api/docs/guides/live-delegation




**Given this scenario showcase pertains to live video along with audio, WebRTC is the preferred transport method for this use case.**



