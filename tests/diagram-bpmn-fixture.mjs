export const approvalBpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="ApprovalModel" targetNamespace="https://example.com/approval">
  <bpmn:collaboration id="Collaboration_Review">
    <bpmn:participant id="Pool_Review" name="审批 / Approbation" processRef="Process_Review"/>
  </bpmn:collaboration>
  <bpmn:process id="Process_Review" isExecutable="false">
    <bpmn:laneSet id="Lanes_Review">
      <bpmn:lane id="Lane_Receive" name="收件"><bpmn:flowNodeRef>Start</bpmn:flowNodeRef><bpmn:flowNodeRef>Task_Review</bpmn:flowNodeRef></bpmn:lane>
      <bpmn:lane id="Lane_Decision" name="Vérification"><bpmn:flowNodeRef>Decision</bpmn:flowNodeRef><bpmn:flowNodeRef>Approved</bpmn:flowNodeRef><bpmn:flowNodeRef>Rejected</bpmn:flowNodeRef></bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="Start" name="送达"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="Task_Review" name="核对资料"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:userTask>
    <bpmn:exclusiveGateway id="Decision" name="Dossier complet ?"><bpmn:incoming>F2</bpmn:incoming><bpmn:outgoing>F3</bpmn:outgoing><bpmn:outgoing>F4</bpmn:outgoing></bpmn:exclusiveGateway>
    <bpmn:endEvent id="Approved" name="通过"><bpmn:incoming>F3</bpmn:incoming></bpmn:endEvent>
    <bpmn:endEvent id="Rejected" name="À compléter"><bpmn:incoming>F4</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Task_Review"/>
    <bpmn:sequenceFlow id="F2" sourceRef="Task_Review" targetRef="Decision"/>
    <bpmn:sequenceFlow id="F3" name="Oui" sourceRef="Decision" targetRef="Approved"/>
    <bpmn:sequenceFlow id="F4" name="Non" sourceRef="Decision" targetRef="Rejected"/>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="ApprovalDiagram"><bpmndi:BPMNPlane id="ApprovalPlane" bpmnElement="Collaboration_Review">
<bpmndi:BPMNShape id="Pool_Review_di" bpmnElement="Pool_Review" isHorizontal="true"><dc:Bounds x="80" y="55" width="760" height="330"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Lane_Receive_di" bpmnElement="Lane_Receive" isHorizontal="true"><dc:Bounds x="110" y="55" width="730" height="145"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Lane_Decision_di" bpmnElement="Lane_Decision" isHorizontal="true"><dc:Bounds x="110" y="200" width="730" height="185"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Start_di" bpmnElement="Start"><dc:Bounds x="142" y="119" width="36" height="36"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Task_Review_di" bpmnElement="Task_Review"><dc:Bounds x="250" y="102" width="132" height="70"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Decision_di" bpmnElement="Decision"><dc:Bounds x="468" y="259" width="50" height="50"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Approved_di" bpmnElement="Approved"><dc:Bounds x="670" y="266" width="36" height="36"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="Rejected_di" bpmnElement="Rejected"><dc:Bounds x="670" y="333" width="36" height="36"/></bpmndi:BPMNShape>
<bpmndi:BPMNEdge id="F1_di" bpmnElement="F1"><di:waypoint x="178" y="137"/><di:waypoint x="250" y="137"/></bpmndi:BPMNEdge>
<bpmndi:BPMNEdge id="F2_di" bpmnElement="F2"><di:waypoint x="382" y="137"/><di:waypoint x="493" y="137"/><di:waypoint x="493" y="259"/></bpmndi:BPMNEdge>
<bpmndi:BPMNEdge id="F3_di" bpmnElement="F3"><di:waypoint x="518" y="284"/><di:waypoint x="670" y="284"/></bpmndi:BPMNEdge>
<bpmndi:BPMNEdge id="F4_di" bpmnElement="F4"><di:waypoint x="493" y="309"/><di:waypoint x="493" y="351"/><di:waypoint x="670" y="351"/></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;
